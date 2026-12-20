import Link from "next/link";

export default function SignedOutPage() {
    return (
        <main className="signed-out-page">
            <h1>Вы вышли из системы</h1>
            <Link className="button button--primary" href="/api/auth/login?return_to=%2F">
                Войти
            </Link>
        </main>
    );
}
