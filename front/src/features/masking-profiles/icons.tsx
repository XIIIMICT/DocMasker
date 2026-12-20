import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

export function Brain(props: IconProps) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" {...props}>
            <path d="M12 5.2a3.1 3.1 0 0 0-5.8 1.5 3.2 3.2 0 0 0-1.6 5.6A3.1 3.1 0 0 0 7 18.1c.7 1.2 2 1.9 3.5 1.9.6 0 1.1-.1 1.5-.4V5.2Z" />
            <path d="M12 5.2a3.1 3.1 0 0 1 5.8 1.5 3.2 3.2 0 0 1 1.6 5.6 3.1 3.1 0 0 1-2.4 5.8c-.7 1.2-2 1.9-3.5 1.9-.6 0-1.1-.1-1.5-.4V5.2Z" />
            <path d="M8 9.5c1.3 0 2.2.8 2.2 2M8 15c1.3 0 2.2-.8 2.2-2M16 9.5c-1.3 0-2.2.8-2.2 2M16 15c-1.3 0-2.2-.8-2.2-2" />
        </svg>
    );
}

export function Community(props: IconProps) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" {...props}>
            <circle cx="9" cy="8" r="3" />
            <path d="M3.5 19v-1.3A4.7 4.7 0 0 1 8.2 13h1.6a4.7 4.7 0 0 1 4.7 4.7V19H3.5Z" />
            <path d="M16 5.5a3 3 0 0 1 0 5.8M17.3 13.2a4.6 4.6 0 0 1 3.2 4.4V19h-3.5" />
        </svg>
    );
}

export function Globe(props: IconProps) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" {...props}>
            <circle cx="12" cy="12" r="9" />
            <path d="M3.5 12h17M12 3c2.2 2.4 3.3 5.4 3.3 9s-1.1 6.6-3.3 9c-2.2-2.4-3.3-5.4-3.3-9S9.8 5.4 12 3Z" />
        </svg>
    );
}

export function SettingsProfiles(props: IconProps) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" {...props}>
            <path d="M4 5.5h16M4 12h16M4 18.5h16" />
            <circle cx="9" cy="5.5" r="2" fill="var(--background)" />
            <circle cx="15" cy="12" r="2" fill="var(--background)" />
            <circle cx="8" cy="18.5" r="2" fill="var(--background)" />
        </svg>
    );
}
