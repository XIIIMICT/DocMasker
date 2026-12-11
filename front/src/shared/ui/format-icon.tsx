import { GameIcon } from "./game-icon";

/** Original angular symbols on the existing format controls, no new workflow. */
export function FormatIcon({ kind }: { kind: "office" | "word" | "excel" | "pdf" }) {
    return (
        <>
            <svg
                viewBox="0 0 64 64"
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                className="format-symbol ordinary-icon"
                aria-hidden="true"
            >
                {kind === "office" ? (
                    <path d="M8 5h28l10 11v35H8zM35 5v13h11M16 27h19M16 35h13M25 29h31v30H25zM25 39h31M36 29v30M46 39v20M25 49h31" />
                ) : kind === "word" ? (
                    <path d="M15 5h25l10 11v43H15zM39 5v13h11M23 29h19M23 38h19M23 47h13" />
                ) : kind === "excel" ? (
                    <path d="M8 9h48v46H8zM8 22h48M23 9v46M39 22v33M8 38h48" />
                ) : (
                    <path d="M7 22V7h15m20 0h15v15M7 42v15h15m20 0h15V42M17 18h30v28H17zM23 26h18m-18 8h12" />
                )}
            </svg>
            <GameIcon name={kind} className="format-symbol" />
        </>
    );
}
