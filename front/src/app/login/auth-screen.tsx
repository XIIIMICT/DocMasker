"use client";

import type { ReactNode } from "react";
import { useEffect, useState } from "react";

function moscowIsDaylight(date: Date): boolean {
    const day = Math.floor(
        (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
            Date.UTC(date.getFullYear(), 0, 0)) /
            86400000,
    );
    const seasonal = Math.sin(((day - 80) / 365) * Math.PI * 2);
    const sunrise = 7 - seasonal * 2.2;
    const sunset = 17 + seasonal * 2.2;
    const moscowHour = (date.getUTCHours() + 3 + date.getUTCMinutes() / 60) % 24;
    return moscowHour >= sunrise && moscowHour < sunset;
}

export function AuthScreen({ children }: { children: ReactNode }) {
    const [daylight, setDaylight] = useState(false);

    useEffect(() => {
        const update = () => setDaylight(moscowIsDaylight(new Date()));
        update();
        const timer = window.setInterval(update, 60_000);
        return () => window.clearInterval(timer);
    }, []);

    return (
        <main
            className={`auth-screen auth-screen--tower ${daylight ? "auth-screen--day" : "auth-screen--night"}`}
        >
            {children}
        </main>
    );
}
