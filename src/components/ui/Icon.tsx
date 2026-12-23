import type { CSSProperties } from "react";
import type { IconName } from "../../lib/symbols";
import { cn } from "../../lib/utils";

interface IconProps {
	name: IconName;
	className?: string;
	style?: CSSProperties;
}

/** A macOS system symbol in the current text color. Decorative: label the control around it. */
export function Icon({ name, className, style }: IconProps) {
	return (
		<span
			aria-hidden
			data-icon={name}
			className={cn("icon inline-block h-4 w-4 shrink-0", className)}
			style={{
				maskImage: `var(--icon-${name}, linear-gradient(transparent, transparent))`,
				...style,
			}}
		/>
	);
}
