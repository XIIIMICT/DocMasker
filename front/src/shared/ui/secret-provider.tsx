"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { advanceSecret, readSecret, SECRET_STORAGE_KEY, type SecretSequence } from "./secret-state";

const SecretContext = createContext({ active: false, setActive: (_active: boolean) => {} });

/** A stable ancestor: presentation changes never replace/re-key workflow children. */
export function SecretProvider({ children }: { children: ReactNode }) {
    const [active, update] = useState(false);
    useEffect(() => {
        const sync = () => {
            const next = readSecret({ getItem: (key) => window.localStorage.getItem(key) });
            document.documentElement.dataset.secret = next ? "on" : "off";
            update(next);
        };
        sync();
        const changed = (event: StorageEvent) => {
            if (event.key === SECRET_STORAGE_KEY || event.key === null) sync();
        };
        window.addEventListener("storage", changed);
        return () => window.removeEventListener("storage", changed);
    }, []);
    function setActive(next: boolean) {
        document.documentElement.dataset.secret = next ? "on" : "off";
        update(next);
        try {
            window.localStorage.setItem(SECRET_STORAGE_KEY, next ? "on" : "off");
        } catch {
            /* Presentation still works for this page when storage is denied. */
        }
    }
    return (
        <SecretContext.Provider value={{ active, setActive }}>{children}</SecretContext.Provider>
    );
}

export const useSecret = () => useContext(SecretContext);

/** Used only on login. A native button supplies Enter/Space without double counting. */
export function LoginMascot({
    className = "",
    animated = false,
}: {
    className?: string;
    animated?: boolean;
}) {
    const { active, setActive } = useSecret();
    const sequence = useRef<SecretSequence>({ count: 0, last: 0 });
    const portrait = (
        <img className="auth-card__dog" src="/kashtanka-auth.jpg" alt="Каштанка среди документов" />
    );
    return (
        <button
            type="button"
            className={`login-mascot ${className}`}
            aria-label="Каштанка среди документов"
            onKeyDown={(event) => {
                if (event.repeat && (event.key === "Enter" || event.key === " "))
                    event.preventDefault();
            }}
            onClick={(event) => {
                if (
                    active ||
                    event.button !== 0 ||
                    event.altKey ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.shiftKey
                )
                    return;
                const next = advanceSecret(sequence.current, Date.now());
                sequence.current = next.sequence;
                if (next.enabled) {
                    setActive(true);
                    requestAnimationFrame(() =>
                        document.querySelector<HTMLButtonElement>(".secret-exit")?.focus(),
                    );
                }
            }}
        >
            {animated ? (
                <picture className="block">
                    <source
                        media="(prefers-reduced-motion: no-preference)"
                        type="image/webp"
                        srcSet="/kashtanka-walk.webp"
                    />
                    {portrait}
                </picture>
            ) : (
                portrait
            )}
        </button>
    );
}

export function SecretExit() {
    const { active, setActive } = useSecret();
    if (!active) return null;
    return (
        <button type="button" className="secret-exit" onClick={() => setActive(false)}>
            Обычный режим
        </button>
    );
}
