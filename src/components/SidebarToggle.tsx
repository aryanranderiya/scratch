import { useAppStore } from "../store";
import { Icon } from "./ui/Icon";

export function useSidebarOpen() {
	return useAppStore((s) => (s.wide ? s.sidebar.docked : s.sidebarOverlay));
}

export function SidebarToggle() {
	const open = useSidebarOpen();
	const toggleSidebar = useAppStore((s) => s.toggleSidebar);
	const label = open ? "Hide sidebar" : "Show sidebar";
	return (
		<button
			type="button"
			title={`${label} (⌘\\)`}
			aria-label={label}
			aria-expanded={open}
			onClick={toggleSidebar}
			className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[color-mix(in_oklab,var(--ink)_8%,transparent)] hover:text-[var(--ink)]"
		>
			<Icon name="sidebar" className="h-4 w-4" />
		</button>
	);
}
