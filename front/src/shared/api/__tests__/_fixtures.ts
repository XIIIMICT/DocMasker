// The in-process backend stand URL, repeated by every proxy test. One home so
// it cannot drift between adapter specs.
import { encodeSession, type AuthSession } from "@/shared/auth/session";

export const BACKEND_URL = "http://back:8001";

const TEST_SESSION: AuthSession = {
    sub: "synthetic-subject",
    email: "test-user@docmasker.example",
    name: "Test User",
    preferred_username: "test-user",
    issuer: "http://keycloak.test/realms/docmasker",
    expiresAt: Date.now() + 60_000,
};

export function authenticatedRequest(path = "/api/mask"): Request {
    return new Request(`http://127.0.0.1:5001${path}`, {
        headers: {
            Cookie: `dm_session=${encodeSession(TEST_SESSION)}`,
            Origin: "http://127.0.0.1:5001",
        },
    });
}
