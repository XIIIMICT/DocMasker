const BLOCKED_ELEMENTS = new Set([
    "iframe",
    "object",
    "embed",
    "script",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "link",
    "meta",
    "base",
    "video",
    "audio",
    "source",
]);

/** Treat rendered document nodes as untrusted before inserting them into the preview. */
export function sanitizeDocxPreview(container: HTMLElement): void {
    for (const element of container.querySelectorAll("*")) {
        if (BLOCKED_ELEMENTS.has(element.localName.toLowerCase())) {
            element.remove();
            continue;
        }
        for (const attribute of Array.from(element.attributes)) {
            const name = attribute.name.toLowerCase();
            const value = attribute.value.trim();
            if (
                name.startsWith("on") ||
                ["srcdoc", "srcset", "poster", "action", "formaction", "target"].includes(name)
            ) {
                element.removeAttribute(attribute.name);
            } else if (name === "href" || name === "xlink:href") {
                if (!value.startsWith("#")) element.removeAttribute(attribute.name);
            } else if (name === "src" || name === "data") {
                if (
                    !value.startsWith("blob:") &&
                    !/^data:image\/(?:png|jpeg|gif|webp);/i.test(value)
                )
                    element.removeAttribute(attribute.name);
            }
        }
    }
}
