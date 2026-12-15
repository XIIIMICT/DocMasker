const format = "kashtanka-protected-yaml";
const encoder = new TextEncoder();
const header = {
    format,
    version: 1,
    cipher: "AES-256-GCM",
    kdf: "Argon2id",
    memoryKiB: 65536,
    iterations: 3,
    parallelism: 1,
};
const maxPlain = 40 * 1024 ** 2;
export const maxEnvelope = 56 * 1024 ** 2;
const invalid = () => new Error("Неверный пароль или файл ключей повреждён.");
function encode(bytes: Uint8Array) {
    const parts: string[] = [];
    for (let i = 0; i < bytes.length; i += 24576)
        parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
    return parts.join("");
}
function decode(s: unknown, max: number) {
    if (typeof s !== "string" || s.length > 4 * Math.ceil(max / 3)) throw invalid();
    const raw = atob(s);
    if (raw.length > max || btoa(raw) !== s) throw invalid();
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
}
async function derive(password: string, salt: Uint8Array) {
    if (!password || password.length > 256) throw invalid();
    const { argon2id } = await import("hash-wasm");
    const bytes = await argon2id({
        password: encoder.encode(password),
        salt,
        memorySize: header.memoryKiB,
        iterations: header.iterations,
        parallelism: header.parallelism,
        hashLength: 32,
        outputType: "binary",
    });
    try {
        return await crypto.subtle.importKey("raw", new Uint8Array(bytes), "AES-GCM", false, [
            "encrypt",
            "decrypt",
        ]);
    } finally {
        bytes.fill(0);
    }
}
export function generatePassword(length: 16 | 24 | 32 = 24, symbols = false) {
    const alphabet =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789" +
        (symbols ? "!@#$%&*+-_=?" : "");
    const limit = 256 - (256 % alphabet.length);
    let password = "";
    while (password.length < length) {
        for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
            if (byte >= limit) continue;
            password += alphabet[byte % alphabet.length];
            if (password.length === length) break;
        }
    }
    return password;
}
export async function protectKeys(file: Blob, password: string) {
    if (!file.size || file.size > maxPlain || Array.from(password).length < 8) throw invalid();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await derive(password, salt);
    const plain = new Uint8Array(await file.arrayBuffer());
    try {
        const ciphertext = await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify(header)) },
            key,
            plain,
        );
        return new Blob(
            [
                JSON.stringify({
                    ...header,
                    salt: encode(salt),
                    iv: encode(iv),
                    ciphertext: encode(new Uint8Array(ciphertext)),
                }),
            ],
            { type: "application/yaml" },
        );
    } finally {
        plain.fill(0);
    }
}
export async function openKeys(file: File, ask: () => Promise<string>) {
    if (file.size > maxEnvelope) throw invalid();
    const prefix = await file.slice(0, 128).text();
    if (!prefix.includes(format)) return file;
    try {
        const data = JSON.parse(await file.text());
        if (
            Object.keys(data).length !== Object.keys(header).length + 3 ||
            Object.entries(header).some(([k, v]) => data[k] !== v)
        )
            throw invalid();
        const salt = decode(data.salt, 16),
            iv = decode(data.iv, 12),
            ciphertext = decode(data.ciphertext, maxPlain + 16);
        if (salt.length !== 16 || iv.length !== 12 || ciphertext.length <= 16) throw invalid();
        const key = await derive(await ask(), salt);
        const plain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify(header)) },
            key,
            ciphertext,
        );
        return new File([plain], file.name, { type: "application/yaml" });
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") throw error;
        throw invalid();
    }
}
