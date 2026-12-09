import type { NextConfig } from "next";

const nextConfig: NextConfig = {
    output: "standalone",
    distDir: process.env.NEXT_DIST_DIR ?? ".next",
    allowedDevOrigins: ["127.0.0.1", "localhost"],
    // Keep the 25 MiB PDF intact through the auth proxy, including multipart overhead.
    experimental: { proxyClientMaxBodySize: 32 * 1024 * 1024 },
    async headers() {
        return [
            {
                source: "/(.*)",
                headers: [
                    {
                        key: "X-Content-Type-Options",
                        value: "nosniff",
                    },
                    {
                        key: "X-Frame-Options",
                        value: "DENY",
                    },
                    {
                        key: "Referrer-Policy",
                        value: "strict-origin-when-cross-origin",
                    },
                    {
                        key: "Permissions-Policy",
                        value: "camera=(), microphone=(), geolocation=()",
                    },
                ],
            },
        ];
    },
};

export default nextConfig;
