import { LoginScreen } from "./login-screen";

export const dynamic = "force-dynamic";

export default function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
    return <LoginScreen variant="classic" searchParams={searchParams} />;
}
