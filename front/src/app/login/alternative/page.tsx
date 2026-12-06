import { LoginScreen } from "../login-screen";

export const dynamic = "force-dynamic";

export default function AlternativeLoginPage({
    searchParams,
}: {
    searchParams: Promise<{ error?: string }>;
}) {
    return <LoginScreen variant="neon" searchParams={searchParams} />;
}
