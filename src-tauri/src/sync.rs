use crate::error::{AppError, AppResult};
use crate::models::SyncStatus;
use crate::notes::{merge_notes, parse_note_file, serialize_note_file, NoteFileMeta};
use git2::{
    Commit, Cred, ErrorCode, FetchOptions, Index, IndexEntry, IndexTime, MergeOptions, PushOptions,
    RemoteCallbacks, Repository, Signature,
};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

const MAIN_REF: &str = "refs/heads/main";
/// The folder in ~/Library that holds everything in iCloud Drive.
const ICLOUD_DIR: &str = "Mobile Documents";

pub struct SyncManager {
    vault: Mutex<String>,
    history_dir: PathBuf,
    vault_lock: Mutex<()>,
    last_synced_at: Mutex<Option<i64>>,
    last_error: Mutex<Option<String>>,
    syncing: Mutex<bool>,
}

impl SyncManager {
    /// `history_dir` holds the git history of vaults that cannot keep their own.
    pub fn new(vault: String, history_dir: PathBuf) -> Self {
        Self {
            history_dir,
            vault: Mutex::new(vault),
            vault_lock: Mutex::new(()),
            last_synced_at: Mutex::new(None),
            last_error: Mutex::new(None),
            syncing: Mutex::new(false),
        }
    }

    pub fn set_vault(&self, vault: String) {
        *self.vault.lock().unwrap() = vault;
    }

    fn repo_path(&self) -> String {
        self.vault.lock().unwrap().clone()
    }

    /// Where a vault's git history lives. iCloud offloads files it finds idle,
    /// which stalls git for minutes, so an iCloud vault keeps it outside.
    fn git_dir(&self, vault: &Path) -> PathBuf {
        if vault.iter().any(|part| part == ICLOUD_DIR) {
            let path = vault.to_string_lossy();
            self.history_dir.join(uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_URL, path.as_bytes()).to_string())
        } else {
            vault.join(".git")
        }
    }

    fn ensure_repo(&self) -> AppResult<Repository> {
        let path_str = self.repo_path();
        let vault = Path::new(&path_str);
        std::fs::create_dir_all(vault)
            .map_err(|e| AppError::Io(format!("create vault dir: {e}")))?;

        let git_dir = self.git_dir(vault);
        let in_vault = vault.join(".git");
        if git_dir == in_vault {
            return match Repository::open(vault) {
                Ok(repo) => Ok(repo),
                Err(_) => Repository::init(vault).map_err(git("init")),
            };
        }
        if !git_dir.exists() {
            if in_vault.is_dir() {
                move_history(&in_vault, &git_dir)
                    .map_err(|e| AppError::Io(format!("move history out of iCloud: {e}")))?;
            } else {
                Repository::init_bare(&git_dir).map_err(git("init"))?;
            }
        }
        let repo = Repository::open(&git_dir).map_err(git("open"))?;
        // No link file in the vault: iCloud would copy it to Macs without this history.
        repo.set_workdir(vault, false).map_err(git("set vault"))?;
        Ok(repo)
    }

    /// Ensure the local branch is `main` (renaming `master`, or naming the
    /// unborn branch of a fresh vault) so pushes line up with GitHub's default.
    fn ensure_main_branch(&self, repo: &Repository) -> AppResult<()> {
        match repo.head() {
            Ok(head) => {
                if head.is_branch() && head.shorthand() == Some("master") {
                    let commit = head.peel_to_commit().map_err(git("peel head"))?;
                    repo.reference(MAIN_REF, commit.id(), true, "rename master to main")
                        .map_err(git("rename branch"))?;
                    repo.set_head(MAIN_REF).map_err(git("set head"))?;
                }
                Ok(())
            }
            Err(e) if e.code() == ErrorCode::UnbornBranch => {
                repo.set_head(MAIN_REF).map_err(git("set head"))
            }
            Err(e) => Err(git("head")(e)),
        }
    }

    /// Set the `origin` remote to the configured notes repo, creating it if
    /// missing.
    fn ensure_remote(&self, repo: &Repository, remote_url: &str) -> AppResult<()> {
        match repo.find_remote("origin") {
            Ok(r) => {
                if r.url().map(|u| u != remote_url).unwrap_or(true) {
                    repo.remote_set_url("origin", remote_url)
                        .map_err(|e| AppError::Git(format!("set remote url: {e}")))?;
                }
            }
            Err(_) => {
                repo.remote("origin", remote_url)
                    .map_err(|e| AppError::Git(format!("add remote: {e}")))?;
            }
        }
        Ok(())
    }

    /// Commit every change in the vault. Returns false when nothing changed.
    fn commit_all(&self, repo: &Repository, message: &str) -> AppResult<bool> {
        repo.add_ignore_rule(".DS_Store").map_err(git("ignore"))?;
        let mut index = repo.index().map_err(git("index"))?;
        index
            .add_all(["*"].iter(), git2::IndexAddOption::DEFAULT, None)
            .map_err(git("add"))?;
        index.write().map_err(git("write index"))?;
        let tree_id = index.write_tree().map_err(git("write tree"))?;

        let parent = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
        let unchanged = match &parent {
            Some(parent) => parent.tree_id() == tree_id,
            None => index.is_empty(),
        };
        if unchanged {
            return Ok(false);
        }
        let parents: Vec<&Commit> = parent.iter().collect();
        commit_tree(repo, message, tree_id, &parents)?;
        Ok(true)
    }

    fn remote_credentials<'a>(token: &'a str) -> RemoteCallbacks<'a> {
        let mut cb = RemoteCallbacks::new();
        cb.credentials(move |_url, username_from_url, _allowed| {
            Cred::userpass_plaintext(username_from_url.unwrap_or("x-access-token"), token)
        });
        cb
    }

    fn push(&self, repo: &Repository, token: &str) -> AppResult<()> {
        let mut remote = repo.find_remote("origin").map_err(git("remote"))?;
        let mut cb = Self::remote_credentials(token);
        // libgit2 reports a server-side rejection only through this callback.
        cb.push_update_reference(|_, rejection| match rejection {
            Some(reason) => Err(git2::Error::from_str(reason)),
            None => Ok(()),
        });
        let mut opts = PushOptions::new();
        opts.remote_callbacks(cb);

        let head = repo.head().map_err(git("head"))?;
        let refname = head.name().unwrap_or(MAIN_REF);
        remote
            .push(&[format!("{refname}:{refname}")], Some(&mut opts))
            .map_err(git("push"))
    }

    /// Fetch the current branch and return its remote commit, if it exists yet.
    fn fetch<'r>(&self, repo: &'r Repository, token: &str) -> AppResult<Option<Commit<'r>>> {
        let mut remote = repo.find_remote("origin").map_err(git("remote"))?;
        let mut opts = FetchOptions::new();
        opts.remote_callbacks(Self::remote_credentials(token));

        let branch = match repo.head() {
            Ok(head) => head.shorthand().unwrap_or("main").to_string(),
            Err(_) => "main".into(),
        };
        let tracking = format!("refs/remotes/origin/{branch}");
        remote
            .fetch(&[format!("+refs/heads/{branch}:{tracking}")], Some(&mut opts), None)
            .map_err(git("fetch"))?;
        match repo.find_reference(&tracking) {
            Ok(r) => r.peel_to_commit().map(Some).map_err(git("peel remote")),
            Err(e) if e.code() == ErrorCode::NotFound => Ok(None),
            Err(e) => Err(git("remote ref")(e)),
        }
    }

    /// Bring the remote commit into the local branch: adopt it, fast-forward to
    /// it, or merge it when both sides moved on.
    fn integrate(&self, repo: &Repository, remote: &Commit) -> AppResult<()> {
        let Some(local) = repo.head().ok().and_then(|h| h.peel_to_commit().ok()) else {
            checkout(repo, remote.as_object())?;
            repo.reference(MAIN_REF, remote.id(), true, "adopt remote")
                .map_err(git("set branch"))?;
            return Ok(());
        };
        let base = match repo.merge_base(local.id(), remote.id()) {
            Ok(id) => Some(id),
            Err(e) if e.code() == ErrorCode::NotFound => None,
            Err(e) => return Err(git("merge base")(e)),
        };
        if base == Some(local.id()) {
            checkout(repo, remote.as_object())?;
            repo.head()
                .and_then(|mut head| head.set_target(remote.id(), "fast-forward"))
                .map_err(git("fast-forward"))?;
            return Ok(());
        }

        let mut opts = MergeOptions::new();
        opts.find_renames(false); // new notes look alike, so renames are guesses
        let mut index = repo
            .merge_commits(&local, remote, Some(&opts))
            .map_err(git("merge"))?;
        resolve_conflicts(repo, &mut index)?;
        let tree_id = index.write_tree_to(repo).map_err(git("write merge"))?;
        let tree = repo.find_tree(tree_id).map_err(git("find tree"))?;
        checkout(repo, tree.as_object())?;
        commit_tree(repo, "scratch: merge", tree_id, &[&local, remote])
    }

    /// Hold while changing vault files, so a merge never overwrites a save.
    pub fn lock_vault(&self) -> MutexGuard<'_, ()> {
        self.vault_lock.lock().unwrap()
    }

    pub fn sync(&self, token: &str, notes_repo: Option<&str>) -> AppResult<bool> {
        let url = notes_repo
            .filter(|r| !r.is_empty())
            .map(|r| format!("https://github.com/{r}.git"));
        self.sync_with(token, url.as_deref())
    }

    fn sync_with(&self, token: &str, remote_url: Option<&str>) -> AppResult<bool> {
        {
            let mut s = self.syncing.lock().unwrap();
            if *s {
                return Ok(false);
            }
            *s = true;
        }

        let result = (|| -> AppResult<bool> {
            let repo = self.ensure_repo()?;
            self.ensure_main_branch(&repo)?;
            // Unlocked: hashing files that iCloud evicted can take a minute.
            let mut committed = self.commit_all(&repo, "scratch: sync")?;
            if let Some(url) = remote_url {
                self.ensure_remote(&repo, url)?;
                if let Some(remote) = self.fetch(&repo, token)? {
                    if !contains(&repo, &remote)? {
                        let _vault = self.lock_vault();
                        committed |= self.commit_all(&repo, "scratch: sync")?;
                        self.integrate(&repo, &remote)?;
                    }
                }
                if repo.head().is_ok() {
                    self.push(&repo, token)?;
                }
            }

            *self.last_synced_at.lock().unwrap() = Some(chrono::Utc::now().timestamp());
            *self.last_error.lock().unwrap() = None;
            Ok(committed)
        })();

        match result {
            Ok(v) => {
                *self.syncing.lock().unwrap() = false;
                Ok(v)
            }
            Err(e) => {
                *self.last_error.lock().unwrap() = Some(e.to_string());
                *self.syncing.lock().unwrap() = false;
                Err(e)
            }
        }
    }

    pub fn status(&self, remote_configured: bool) -> SyncStatus {
        SyncStatus {
            syncing: *self.syncing.lock().unwrap(),
            last_synced_at: *self.last_synced_at.lock().unwrap(),
            last_error: self.last_error.lock().unwrap().clone(),
            remote_configured,
        }
    }
}

/// Move a git directory, deleting the original only once the copy is complete.
fn move_history(from: &Path, to: &Path) -> std::io::Result<()> {
    let partial = to.with_extension("partial");
    if partial.exists() {
        std::fs::remove_dir_all(&partial)?;
    }
    copy_dir(from, &partial)?;
    std::fs::rename(&partial, to)?;
    std::fs::remove_dir_all(from)
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            // Read the bytes: a plain copy can clone an offloaded file without them.
            std::fs::write(target, std::fs::read(entry.path())?)?;
        }
    }
    Ok(())
}

fn git(context: &'static str) -> impl Fn(git2::Error) -> AppError {
    move |e| AppError::Git(format!("{context}: {e}"))
}

/// Whether the local branch already includes this commit.
fn contains(repo: &Repository, commit: &Commit) -> AppResult<bool> {
    let Some(head) = repo.head().ok().and_then(|h| h.target()) else {
        return Ok(false);
    };
    let descends = repo
        .graph_descendant_of(head, commit.id())
        .map_err(git("compare"))?;
    Ok(head == commit.id() || descends)
}

fn checkout(repo: &Repository, target: &git2::Object) -> AppResult<()> {
    let mut opts = git2::build::CheckoutBuilder::new();
    opts.force();
    repo.checkout_tree(target, Some(&mut opts))
        .map_err(git("checkout"))
}

fn commit_tree(
    repo: &Repository,
    message: &str,
    tree_id: git2::Oid,
    parents: &[&Commit],
) -> AppResult<()> {
    let tree = repo.find_tree(tree_id).map_err(git("find tree"))?;
    let sig = Signature::now("Scratch", "scratch@local").map_err(git("signature"))?;
    repo.commit(Some("HEAD"), &sig, &sig, message, &tree, parents)
        .map_err(git("commit"))?;
    Ok(())
}

/// Settle every conflict without losing text. An edit beats a delete, a note
/// edited on both sides keeps both versions, and other files keep the local one.
fn resolve_conflicts(repo: &Repository, index: &mut Index) -> AppResult<()> {
    let conflicts: Vec<_> = index
        .conflicts()
        .and_then(|c| c.collect::<Result<_, _>>())
        .map_err(git("conflicts"))?;
    for conflict in conflicts {
        let Some(entry) = conflict.our.as_ref().or(conflict.their.as_ref()) else {
            continue; // deleted on both sides
        };
        let path = String::from_utf8(entry.path.clone())
            .map_err(|e| AppError::Git(format!("conflict path: {e}")))?;
        let mut resolved = vec![(path.clone(), entry.id)];

        if let (Some(ours), Some(theirs), Some(stem)) =
            (&conflict.our, &conflict.their, path.strip_suffix(".md"))
        {
            let read = |id| -> AppResult<(NoteFileMeta, String)> {
                let blob = repo.find_blob(id).map_err(git("read blob"))?;
                Ok(parse_note_file(&String::from_utf8_lossy(blob.content()), 0))
            };
            let base = conflict.ancestor.as_ref().map(|e| read(e.id)).transpose()?;
            let merged = merge_notes(base, read(ours.id)?, read(theirs.id)?);
            let write = |(meta, body): &(NoteFileMeta, String)| {
                repo.blob(serialize_note_file(meta, body).as_bytes())
                    .map_err(git("write blob"))
            };
            resolved = vec![(path.clone(), write(&merged.note)?)];
            if let Some(copy) = &merged.conflict_copy {
                let id = write(copy)?;
                let short = &id.to_string()[..7];
                resolved.push((format!("{stem}-conflict-{short}.md"), id));
            }
        }

        index
            .conflict_remove(Path::new(&path))
            .map_err(git("resolve"))?;
        for (path, id) in resolved {
            index
                .add(&IndexEntry {
                    ctime: IndexTime::new(0, 0),
                    mtime: IndexTime::new(0, 0),
                    dev: 0,
                    ino: 0,
                    mode: 0o100644,
                    uid: 0,
                    gid: 0,
                    file_size: 0,
                    id,
                    flags: 0,
                    flags_extended: 0,
                    path: path.into_bytes(),
                })
                .map_err(git("resolve"))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Note;
    use crate::notes::NotesStore;
    use std::path::PathBuf;
    use tempfile::TempDir;

    struct Machine {
        dir: TempDir,
        sync: SyncManager,
    }

    impl Machine {
        fn new() -> Self {
            let dir = TempDir::new().unwrap();
            let sync = SyncManager::new(
                dir.path().to_string_lossy().into_owned(),
                dir.path().join("unused"),
            );
            Self { dir, sync }
        }

        fn notes(&self) -> NotesStore {
            NotesStore::new(self.dir.path().to_path_buf())
        }

        fn write(&self, id: &str, content: &str, updated_at: i64) {
            self.notes()
                .write(&Note {
                    id: id.into(),
                    title: id.into(),
                    content: content.into(),
                    updated_at,
                    created_at: 1,
                    pinned: false,
                    pin_order: None,
                })
                .unwrap();
        }

        fn body(&self, id: &str) -> String {
            self.notes().get(id).unwrap().content
        }

        fn ids(&self) -> Vec<String> {
            let mut ids: Vec<_> = self.notes().list().unwrap().into_iter().map(|n| n.id).collect();
            ids.sort();
            ids
        }

        fn sync(&self, remote: &TempDir) {
            self.sync.sync_with("", Some(remote.path().to_str().unwrap())).unwrap();
        }

        fn commits(&self) -> usize {
            let repo = Repository::open(self.dir.path()).unwrap();
            let mut walk = repo.revwalk().unwrap();
            walk.push_head().unwrap();
            walk.count()
        }
    }

    fn bare_remote() -> TempDir {
        let dir = TempDir::new().unwrap();
        Repository::init_bare(dir.path()).unwrap();
        dir
    }

    #[test]
    fn empty_vault_adopts_an_existing_repo() {
        let remote = bare_remote();
        let (a, b) = (Machine::new(), Machine::new());
        a.write("one", "hello", 1);
        a.sync(&remote);
        b.sync(&remote);
        assert_eq!(b.body("one"), "hello");
    }

    #[test]
    fn vault_with_notes_joins_an_existing_repo() {
        let remote = bare_remote();
        let (a, b) = (Machine::new(), Machine::new());
        a.write("one", "from a", 1);
        a.sync(&remote);
        b.write("two", "from b", 1);
        b.sync(&remote);
        a.sync(&remote);
        assert_eq!(a.ids(), ["one", "two"]);
        assert_eq!(b.ids(), ["one", "two"]);
    }

    #[test]
    fn deleted_note_stays_deleted_on_the_other_machine() {
        let remote = bare_remote();
        let (a, b) = (Machine::new(), Machine::new());
        a.write("one", "x", 1);
        a.write("two", "y", 1);
        a.sync(&remote);
        b.sync(&remote);
        a.notes().delete("one").unwrap();
        a.sync(&remote);
        b.sync(&remote);
        assert_eq!(b.ids(), ["two"]);
        a.sync(&remote);
        assert_eq!(a.ids(), ["two"]);
    }

    #[test]
    fn edits_to_different_notes_merge() {
        let remote = bare_remote();
        let (a, b) = (Machine::new(), Machine::new());
        a.write("one", "x", 1);
        a.write("two", "y", 1);
        a.sync(&remote);
        b.sync(&remote);
        a.write("one", "x from a", 2);
        b.write("two", "y from b", 2);
        a.sync(&remote);
        b.sync(&remote);
        a.sync(&remote);
        for m in [&a, &b] {
            assert_eq!(m.body("one"), "x from a");
            assert_eq!(m.body("two"), "y from b");
        }
    }

    #[test]
    fn conflicting_edits_keep_both_versions() {
        let remote = bare_remote();
        let (a, b) = (Machine::new(), Machine::new());
        a.write("one", "base", 1);
        a.sync(&remote);
        b.sync(&remote);
        a.write("one", "older edit", 2);
        b.write("one", "newer edit", 3);
        a.sync(&remote);
        b.sync(&remote);
        a.sync(&remote);
        assert_eq!(a.ids(), b.ids());
        assert_eq!(a.ids().len(), 2);
        assert_eq!(a.body("one"), "newer edit");
        let copy = a.ids().into_iter().find(|id| id != "one").unwrap();
        let copy = a.notes().get(&copy).unwrap();
        assert_eq!(copy.content, "older edit");
        assert_eq!(copy.title, "one (conflict copy)");
    }

    #[test]
    fn pinning_on_one_machine_and_editing_on_another_is_not_a_conflict() {
        let remote = bare_remote();
        let (a, b) = (Machine::new(), Machine::new());
        a.write("one", "base", 1);
        a.sync(&remote);
        b.sync(&remote);
        a.notes().set_pinned(&["one".into()]).unwrap();
        b.write("one", "edited", 5);
        a.sync(&remote);
        b.sync(&remote);
        assert_eq!(b.ids(), ["one"]);
        let note = b.notes().get("one").unwrap();
        assert_eq!(note.content, "edited");
        assert!(note.pinned);
    }

    #[test]
    fn an_edit_beats_a_delete() {
        let remote = bare_remote();
        let (a, b) = (Machine::new(), Machine::new());
        a.write("one", "base", 1);
        a.sync(&remote);
        b.sync(&remote);
        a.notes().delete("one").unwrap();
        b.write("one", "still needed", 2);
        a.sync(&remote);
        b.sync(&remote);
        a.sync(&remote);
        assert_eq!(a.body("one"), "still needed");
    }

    /// A vault inside iCloud Drive, and the folder its history should move to.
    fn icloud_vault(home: &TempDir) -> (PathBuf, PathBuf) {
        let vault = home.path().join("Mobile Documents/com~apple~CloudDocs/Scratch");
        std::fs::create_dir_all(&vault).unwrap();
        (vault, home.path().join("history"))
    }

    fn head(repo: &Repository) -> git2::Oid {
        repo.head().unwrap().target().unwrap()
    }

    #[test]
    fn history_moves_out_of_icloud_and_keeps_syncing() {
        let remote = bare_remote();
        let url = remote.path().to_str().unwrap();
        let home = TempDir::new().unwrap();
        let (vault, history) = icloud_vault(&home);

        // The history as an earlier version left it: a normal repo in the vault.
        std::fs::write(vault.join("one.md"), "hello").unwrap();
        let old = Repository::init(&vault).unwrap();
        old.set_head(MAIN_REF).unwrap();
        let sync = SyncManager::new(vault.to_string_lossy().into_owned(), history);
        sync.commit_all(&old, "before").unwrap();
        let before = head(&old);
        drop(old);

        sync.sync_with("", Some(url)).unwrap();
        assert!(!vault.join(".git").exists());
        assert_eq!(head(&sync.ensure_repo().unwrap()), before);
        assert_eq!(std::fs::read_to_string(vault.join("one.md")).unwrap(), "hello");

        std::fs::write(vault.join("two.md"), "more").unwrap();
        sync.sync_with("", Some(url)).unwrap();
        assert!(!vault.join(".git").exists());
        let other = Machine::new();
        other.sync(&remote);
        assert_eq!(other.ids(), ["one", "two"]);

        // And changes still come back in, deletes included.
        other.notes().delete("one").unwrap();
        other.sync(&remote);
        sync.sync_with("", Some(url)).unwrap();
        assert!(!vault.join("one.md").exists());
    }

    #[test]
    fn a_new_icloud_vault_never_holds_history() {
        let remote = bare_remote();
        let a = Machine::new();
        a.write("one", "hello", 1);
        a.sync(&remote);

        let home = TempDir::new().unwrap();
        let (vault, history) = icloud_vault(&home);
        let sync = SyncManager::new(vault.to_string_lossy().into_owned(), history);
        sync.sync_with("", Some(remote.path().to_str().unwrap())).unwrap();
        assert!(vault.join("one.md").exists());
        assert!(!vault.join(".git").exists());
    }

    #[test]
    fn an_interrupted_move_starts_over() {
        let home = TempDir::new().unwrap();
        let (vault, history) = icloud_vault(&home);
        std::fs::write(vault.join("one.md"), "hello").unwrap();
        Repository::init(&vault).unwrap();
        let sync = SyncManager::new(vault.to_string_lossy().into_owned(), history);
        let partial = sync.git_dir(&vault).with_extension("partial");
        std::fs::create_dir_all(&partial).unwrap();
        std::fs::write(partial.join("HEAD"), "half a file").unwrap();

        assert!(sync.sync_with("", None).unwrap());
        assert!(!partial.exists());
        assert!(!vault.join(".git").exists());
    }

    #[test]
    fn syncing_without_changes_makes_no_commit() {
        let remote = bare_remote();
        let a = Machine::new();
        a.write("one", "x", 1);
        std::fs::write(PathBuf::from(a.dir.path()).join(".DS_Store"), "junk").unwrap();
        a.sync(&remote);
        let before = a.commits();
        a.sync(&remote);
        assert_eq!(a.commits(), before);
    }
}
