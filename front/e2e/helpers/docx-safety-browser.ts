// Real-browser sanitizer harness; never imported by the application.
import { sanitizeDocxPreview } from "../../src/shared/ui/docx-safety";
Object.assign(window, { PreviewSafety: { sanitizeDocxPreview } });
