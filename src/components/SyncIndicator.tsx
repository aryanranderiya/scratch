import { useEffect, useRef } from "react";
import { cn, formatRelative } from "../lib/utils";
import { useAppStore } from "../store";
import { Icon } from "./ui/Icon";

export function SyncIndicator() {
	const sync = useAppStore((s) => s.sync);
	const syncNow = useAppStore((s) => s.syncNow);
	const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
	const config = useAppStore((s) => s.config);
	const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

	const interval = config?.syncIntervalSeconds ?? 180;

	useEffect(() => {
		if (intervalRef.current) clearInterval(intervalRef.current);
		intervalRef.current = setInterval(() => {
			void syncNow();
		}, Math.max(interval, 10) * 1000);
		return () => {
			if (intervalRef.current) clearInterval(intervalRef.current);
		};
	}, [interval, syncNow]);

	const { syncing, lastError, lastSyncedAt, remoteConfigured } = sync;
	const localOnly = !remoteConfigured && !lastError;

	const title = lastError
		? `Sync failed: ${lastError} — click to retry`
		: localOnly
			? "Notes are only on this computer — click to choose a repo to sync to"
			: lastSyncedAt
				? `Synced ${formatRelative(lastSyncedAt)} — click to sync now`
				: "Not synced yet — click to sync now";

	return (
		<button
			type="button"
			onClick={() => (localOnly ? setSettingsOpen(true) : void syncNow())}
			title={title}
			aria-label={title}
			className={cn(
				"flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors",
				lastError
					? "text-[var(--danger)] hover:bg-[color-mix(in_oklab,var(--ink)_8%,transparent)]"
					: "text-[var(--ink-secondary)] hover:bg-[color-mix(in_oklab,var(--ink)_8%,transparent)] hover:text-[var(--ink)]",
			)}
		>
			{syncing ? (
				<Icon name="sync" className="h-3.5 w-3.5 animate-spin" />
			) : lastError ? (
				<Icon name="warning" className="h-3.5 w-3.5" />
			) : localOnly ? (
				<Icon name="local" className="h-3.5 w-3.5" />
			) : lastSyncedAt ? (
				<Icon name="check-circle" className="h-3.5 w-3.5 text-[var(--success)]" />
			) : (
				<Icon name="sync" className="h-3.5 w-3.5" />
			)}
		</button>
	);
}
