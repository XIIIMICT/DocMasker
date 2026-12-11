import type { ReactNode, SVGProps } from "react";

export type GameIconName =
    | "office"
    | "word"
    | "excel"
    | "pdf"
    | "upload"
    | "download"
    | "key"
    | "archive"
    | "search"
    | "edit"
    | "book"
    | "stats"
    | "clock"
    | "back"
    | "down"
    | "plus"
    | "check"
    | "info"
    | "settings"
    | "brain"
    | "community"
    | "globe"
    | "computer"
    | "sun"
    | "moon"
    | "headset"
    | "mail"
    | "printer"
    | "building"
    | "user"
    | "pin"
    | "card"
    | "coins"
    | "phone"
    | "link";

/** Original small-screen silhouettes, with comic ink, cut-paper depth and gold hardware. */
function drawing(name: GameIconName): ReactNode {
    switch (name) {
        case "office":
            return (
                <>
                    <path className="game-paper" d="M4 3h13l5 5v20H4z" />
                    <path className="game-gold" d="M17 3v6h5" />
                    <path className="game-line" d="M8 13h9M8 18h6M8 23h6" />
                    <path className="game-hot" d="M16 15h13v15H16z" />
                    <path className="game-paper" d="M19 18h7v9h-7z" />
                    <path className="game-line" d="M22 18v9m-3-5h7" />
                </>
            );
        case "word":
            return (
                <>
                    <path className="game-paper" d="M7 3h13l6 6v20H7z" />
                    <path className="game-hot" d="M20 3v7h6M7 4h8v9H7z" />
                    <path className="game-line" d="m11 18 2 7 3-5 3 5 3-7M12 14h10" />
                </>
            );
        case "excel":
            return (
                <>
                    <path className="game-gold" d="m4 8 21-4 3 21-21 4z" />
                    <path className="game-paper" d="M5 5h21v22H5z" />
                    <path className="game-hot" d="M5 5h21v7H5z" />
                    <path className="game-line" d="M12 12v15M19 12v15M5 19h21" />
                </>
            );
        case "pdf":
            return (
                <>
                    <path className="game-gold" d="M2 19h28v11H2z" />
                    <path className="game-hot" d="m4 17 3-14 22 3-3 13z" />
                    <path className="game-violet" d="m9 7 16 2-2 7-16-2z" />
                    <path className="game-paper" d="M6 17h18l4 6H3z" />
                    <path className="game-line" d="M8 27h11" />
                    <path className="game-shine" d="M8 20h16" />
                    <circle className="game-hot" cx="26" cy="27" r="1.3" />
                </>
            );
        case "upload":
            return (
                <>
                    <path className="game-gold" d="M3 19h6v6h16v-6h6v12H3z" />
                    <path className="game-hot" d="M13 23V13H7L17 2l10 11h-6v10z" />
                    <path className="game-shine" d="M16 18v-6" />
                </>
            );
        case "download":
            return (
                <>
                    <path className="game-gold" d="M4 20h24v9H4z" />
                    <path className="game-hot" d="M12 3h8v12h6L16 25 6 15h6z" />
                    <path className="game-line" d="M8 25h3m12 0h1" />
                </>
            );
        case "key":
            return (
                <>
                    <path
                        className="game-gold"
                        d="M18 5a8 8 0 0 0-11 11L3 26l5 3 4-5 3 1 3-4-1-3A8 8 0 0 0 18 5Z"
                    />
                    <circle className="game-hot" cx="17" cy="10" r="3" />
                    <path className="game-line" d="m6 24 6-9" />
                </>
            );
        case "archive":
            return (
                <>
                    <path className="game-hot" d="M4 8h24v20H4z" />
                    <path className="game-gold" d="M3 4h26v7H3zM13 11h6v17h-6z" />
                    <path className="game-line" d="M14 13h4m-4 4h4m-4 4h4" />
                    <path className="game-paper" d="M12 23h8v6h-8z" />
                </>
            );
        case "search":
            return (
                <>
                    <path className="game-hot" d="m19 18 10 9-4 4-9-11z" />
                    <circle className="game-gold" cx="13" cy="12" r="10" />
                    <circle className="game-violet" cx="13" cy="12" r="6" />
                    <path className="game-shine" d="m9 12 4-4" />
                </>
            );
        case "edit":
            return (
                <>
                    <path className="game-paper" d="M4 7h20v22H4z" />
                    <path className="game-gold" d="m12 20 13-16 5 4-13 16-8 3z" />
                    <path className="game-hot" d="m22 8 4 4 4-4-5-4z" />
                    <path className="game-ink" d="m9 27 3-7 5 4z" />
                </>
            );
        case "book":
            return (
                <>
                    <path className="game-gold" d="M3 5q7-3 13 1 6-4 13-1v22q-7-3-13 1-6-4-13-1z" />
                    <path
                        className="game-paper"
                        d="M6 3q6-1 10 3 4-4 10-3v20q-6-1-10 3-4-4-10-3z"
                    />
                    <path className="game-line" d="M16 6v20M9 9l4 1m-4 5 4 1m6-6 4-1m-4 7 4-1" />
                    <path className="game-hot" d="M21 3h4v11l-2-2-2 2z" />
                </>
            );
        case "stats":
            return (
                <>
                    <path className="game-paper" d="M4 4v24h25" fill="none" />
                    <path className="game-hot" d="M8 18h5v9H8z" />
                    <path className="game-gold" d="M16 12h5v15h-5z" />
                    <path className="game-paper" d="M24 5h5v22h-5z" />
                    <path className="game-line" d="m8 12 9-6 4 2 7-6" />
                </>
            );
        case "clock":
            return (
                <>
                    <path className="game-gold" d="M12 3h8v26h-8z" />
                    <circle className="game-hot" cx="16" cy="16" r="12" />
                    <circle className="game-paper" cx="16" cy="16" r="9" />
                    <path className="game-line" d="M16 9v8l5 3" />
                </>
            );
        case "back":
            return <path className="game-gold" d="m3 16 11-11v7h15v8H14v7z" />;
        case "down":
            return <path className="game-gold" d="m4 8 12 10L28 8v9L16 28 4 17z" />;
        case "plus":
            return <path className="game-gold" d="M12 3h8v9h9v8h-9v9h-8v-9H3v-8h9z" />;
        case "check":
            return (
                <>
                    <path
                        className="game-hot"
                        d="m16 2 5 4 7 1-1 7 3 5-5 4-3 7-7-2-6 2-3-6-5-5 4-5-1-7 7-1z"
                    />
                    <path className="game-paper" d="m7 16 5 5L25 8l3 4-16 15-8-8z" />
                </>
            );
        case "info":
            return (
                <>
                    <path className="game-gold" d="M3 3h26v21H18l-7 6v-6H3z" />
                    <circle className="game-ink" cx="16" cy="9" r="1.5" />
                    <path className="game-line" d="M16 14v6" />
                </>
            );
        case "settings":
            return (
                <>
                    <path
                        className="game-hot"
                        d="m12 3 8 0 1 5 5-1 4 7-4 4 3 4-5 7-5-2-3 4-7-4 1-5-6-1-1-8 5-2z"
                    />
                    <circle className="game-gold" cx="16" cy="17" r="6" />
                    <circle className="game-ink" cx="16" cy="17" r="2" />
                </>
            );
        case "brain":
            return (
                <>
                    <path
                        className="game-hot"
                        d="M16 6C8-1 1 9 5 14c-6 6 2 16 9 12l2-3 2 3c7 4 15-6 9-12 4-5-3-15-11-8Z"
                    />
                    <path
                        className="game-line"
                        d="M16 6v17M8 8l4 4-3 5m15-9-4 4 3 5m-16 4 6-1m12 1-6-1"
                    />
                    <path className="game-gold" d="m14 11 6 0-4 5h4l-7 8 2-7h-3z" />
                </>
            );
        case "community":
            return (
                <>
                    <circle className="game-hot" cx="7" cy="10" r="4" />
                    <circle className="game-hot" cx="25" cy="10" r="4" />
                    <path className="game-hot" d="M1 26v-7q6-7 12 0v7m6 0v-7q6-7 12 0v7" />
                    <circle className="game-gold" cx="16" cy="9" r="6" />
                    <path className="game-paper" d="M7 29v-7q9-11 18 0v7z" />
                    <path className="game-line" d="m11 22 5 4 5-4" />
                </>
            );
        case "globe":
            return (
                <>
                    <circle className="game-violet" cx="16" cy="16" r="13" />
                    <path
                        className="game-paper"
                        d="m8 6 7-2 3 6-5 3-1 5-6-3-2-5m17-2 7 5-3 9-6 6-2-8 4-5z"
                    />
                    <path className="game-gold" d="M3 19q13 6 26-9v5Q16 29 3 24z" />
                </>
            );
        case "computer":
            return (
                <>
                    <path className="game-hot" d="M2 3h28v21H2z" />
                    <path className="game-violet" d="M5 6h22v14H5z" />
                    <path className="game-gold" d="M13 24h6v4h7v3H6v-3h7z" />
                    <path className="game-shine" d="m8 14 5-5m-1 8 7-7" />
                </>
            );
        case "sun":
            return (
                <>
                    <path
                        className="game-hot"
                        d="m16 1 3 7 7-4-2 8 7 4-7 3 3 8-8-3-3 7-4-7-8 3 4-8-7-3 7-4-4-8 8 4z"
                    />
                    <circle className="game-gold" cx="16" cy="16" r="8" />
                    <path className="game-shine" d="m12 13 3-2" />
                </>
            );
        case "moon":
            return (
                <>
                    <path className="game-gold" d="M25 25C8 33-2 12 14 3c-3 13 5 17 15 13z" />
                    <path className="game-hot" d="m25 2 1 4 4 1-4 1-1 4-1-4-4-1 4-1z" />
                    <path className="game-line" d="m8 17 2 2" />
                </>
            );
        case "headset":
            return (
                <>
                    <path
                        className="game-gold"
                        d="M3 19v-5a13 13 0 0 1 26 0v7h-5v-7a8 8 0 0 0-16 0v7H3z"
                    />
                    <path className="game-hot" d="M2 14h7v12H2zm21 0h7v12h-7z" />
                    <path className="game-line" d="M26 26q0 4-10 3" />
                    <path className="game-paper" d="M13 26h6v5h-6z" />
                </>
            );
        case "mail":
            return (
                <>
                    <path className="game-gold" d="M3 8h26v21H3z" />
                    <path className="game-paper" d="m3 8 13 11L29 8z" />
                    <path className="game-line" d="m3 29 9-11m17 11-9-11" />
                    <path className="game-hot" d="M20 3h9v9l-3-3-7 7-4-4 8-6z" />
                </>
            );
        case "printer":
            return (
                <>
                    <path className="game-paper" d="M8 3h16v10H8z" />
                    <path className="game-hot" d="M3 11h26v13H3z" />
                    <path className="game-gold" d="M7 18h18v12H7z" />
                    <path className="game-line" d="M11 22h10m-10 4h10M24 15h1" />
                </>
            );
        case "building":
            return (
                <>
                    <path className="game-violet" d="M5 7 24 3v26H5z" />
                    <path
                        className="game-gold"
                        d="M9 10h4v4H9zm8-1h4v4h-4zM9 18h4v4H9zm8-1h4v4h-4z"
                    />
                    <path className="game-hot" d="M2 26h28v5H2z" />
                </>
            );
        case "user":
            return (
                <>
                    <path className="game-paper" d="M4 29v-6q12-13 24 0v6z" />
                    <circle className="game-gold" cx="16" cy="11" r="8" />
                    <path className="game-shine" d="m12 8 3-2" />
                    <path className="game-hot" d="m11 23 5 4 5-4" fill="none" />
                </>
            );
        case "pin":
            return (
                <>
                    <path
                        className="game-hot"
                        d="M16 30S3 20 3 13a13 13 0 0 1 26 0c0 7-13 17-13 17Z"
                    />
                    <circle className="game-gold" cx="16" cy="13" r="6" />
                    <path className="game-ink" d="M14 10h4v6h-4z" />
                </>
            );
        case "card":
            return (
                <>
                    <path className="game-hot" d="m2 8 25-4 3 20-25 4z" />
                    <path className="game-gold" d="M3 7h26v20H3z" />
                    <path className="game-ink" d="M3 11h26v5H3z" />
                    <path className="game-paper" d="M7 19h7v4H7z" />
                    <path className="game-line" d="M20 22h5" />
                </>
            );
        case "coins":
            return (
                <>
                    <circle className="game-hot" cx="12" cy="12" r="9" />
                    <path className="game-shine" d="M12 7v10M9 9h6m-6 6h6" />
                    <circle className="game-gold" cx="22" cy="22" r="9" />
                    <path className="game-line" d="M22 17v10M19 19h6m-6 6h6" />
                </>
            );
        case "phone":
            return (
                <>
                    <path className="game-hot" d="M8 2h17v28H8z" />
                    <path className="game-violet" d="M10 7h13v17H10z" />
                    <path className="game-gold" d="M13 3h7v3h-7zM14 26h5" />
                    <path className="game-shine" d="m13 13 5-3" />
                </>
            );
        case "link":
            return (
                <>
                    <path
                        className="game-gold"
                        d="m16 4 8-1 6 6-2 8-7 7-6-6 7-7-1-2-2-1-7 7-6-6z"
                    />
                    <path
                        className="game-hot"
                        d="m16 28-8 1-6-6 2-8 7-7 6 6-7 7 1 2 2 1 7-7 6 6z"
                    />
                </>
            );
    }
}

export function GameIcon({
    name,
    className = "",
    ...props
}: SVGProps<SVGSVGElement> & { name: GameIconName }) {
    const art = drawing(name);
    return (
        <svg
            {...props}
            className={`game-icon ${className}`}
            width={props.width ?? 24}
            height={props.height ?? 24}
            viewBox="0 0 34 34"
            fill="none"
            aria-hidden="true"
            focusable="false"
            data-game-icon={name}
        >
            <g className="game-icon__shadow" transform="translate(1.5 1.5)">
                {art}
            </g>
            <g
                className="game-icon__drawing"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
            >
                {art}
            </g>
        </svg>
    );
}
