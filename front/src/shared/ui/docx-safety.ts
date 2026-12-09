import DOMPurify from "dompurify";

export function safePreviewHref(href: string, base: string): boolean {
    if (href.startsWith("#")) return true;
    try {
        return ["http:", "https:", "mailto:", "tel:"].includes(new URL(href, base).protocol);
    } catch {
        return false;
    }
}

/** Treat preview output as untrusted document content, never as application HTML. */
export function sanitizeDocxPreview(container: HTMLElement): void {
    DOMPurify.sanitize(container, {
        IN_PLACE: true,
        FORBID_TAGS: [
            "iframe",
            "object",
            "embed",
            "script",
            "form",
            "input",
            "button",
            "textarea",
            "link",
            "meta",
            "base",
        ],
        FORBID_ATTR: ["srcdoc"],
    });
    for (const anchor of container.querySelectorAll<HTMLAnchorElement>("a[href]")) {
        const href = anchor.getAttribute("href") ?? "";
        if (href.startsWith("#")) continue;
        if (!safePreviewHref(href, document.baseURI)) {
            anchor.removeAttribute("href");
            continue;
        }
        anchor.rel = "noopener noreferrer";
        anchor.target = "_blank";
    }
    // Embedded document resources may only use package-local object URLs.
    for (const resource of container.querySelectorAll("[src], [srcset], [poster]")) {
        resource.removeAttribute("srcset");
        resource.removeAttribute("poster");
        const source = resource.getAttribute("src") ?? "";
        if (!source.startsWith("blob:") && !/^data:image\/(?:png|jpeg|gif|webp);/i.test(source))
            resource.removeAttribute("src");
    }
}
