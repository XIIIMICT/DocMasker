export const SECRET_STORAGE_KEY = "kashtanka.secret-presentation";
export const SECRET_WINDOW_MS = 5_000;
export type SecretSequence = { count: number; last: number };

/** Only this literal admits the presentation; no payload or workflow is stored. */
export function readSecret(storage: Pick<Storage, "getItem">): boolean {
    try {
        return storage.getItem(SECRET_STORAGE_KEY) === "on";
    } catch {
        return false;
    }
}

/** Seven separate activations, with a bounded pause; the trigger resets itself. */
export function advanceSecret(sequence: SecretSequence, now: number) {
    const count =
        now >= sequence.last && now - sequence.last <= SECRET_WINDOW_MS ? sequence.count + 1 : 1;
    return { enabled: count === 7, sequence: { count: count === 7 ? 0 : count, last: now } };
}

export function secretBootstrap(): string {
    return `(function(){var s=false;try{s=localStorage.getItem("${SECRET_STORAGE_KEY}")==="on"}catch(e){}document.documentElement.dataset.secret=s?"on":"off"})()`;
}
