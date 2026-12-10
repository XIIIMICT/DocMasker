import type { CSSProperties } from "react";

/** Fixed, deterministic decoration behind the UI, never inside a viewer. */
export function SecretSnow() {
    return (
        <div className="secret-snow" aria-hidden="true">
            {Array.from({ length: 18 }, (_, i) => (
                <span
                    className="secret-snow__flake"
                    key={i}
                    style={
                        {
                            "--snow-x": `${(i * 37 + 3) % 100}%`,
                            "--snow-delay": `${-i * 1.7}s`,
                            "--snow-duration": `${18 + (i % 5) * 3}s`,
                            "--snow-size": `${18 + (i % 3) * 7}px`,
                            "--snow-drift": `${40 + (i % 4) * 20}px`,
                        } as CSSProperties
                    }
                >
                    {i % 2 ? (
                        "$"
                    ) : (
                        <svg viewBox="0 0 32 32" fill="none">
                            <path
                                d="M16 3C10 8 4 10 4 19c0 7 6 10 12 10s12-3 12-10c0-9-6-11-12-16Z"
                                fill="#A94F2A"
                                stroke="#FFD391"
                                strokeWidth="1.5"
                            />
                            <path d="M5 22c3-4 19-4 22 0-2 5-6 7-11 7S7 27 5 22Z" fill="#EEC08B" />
                            <path
                                d="M11 10c-3 3-4 5-4 9"
                                stroke="#F9A56B"
                                strokeWidth="2"
                                strokeLinecap="round"
                            />
                        </svg>
                    )}
                </span>
            ))}
        </div>
    );
}
