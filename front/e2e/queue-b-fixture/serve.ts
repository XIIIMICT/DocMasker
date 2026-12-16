import tailwind from "@tailwindcss/postcss";
import postcss from "postcss";

import index from "./index.html";

// Compile installed styles locally, in memory; no dependency or app build.
const compiled = await postcss([tailwind({ base: `${import.meta.dir}/../..` })]).process(
    '@import "tailwindcss"; @import "@heroui/styles";',
    { from: `${import.meta.dir}/fixture.css` },
);
Bun.serve({
    hostname: "127.0.0.1",
    port: 5017,
    routes: {
        "/": index,
        "/fixture.css": () =>
            new Response(compiled.css, { headers: { "Content-Type": "text/css" } }),
    },
    development: true,
});
console.log("Synthetic queue: http://127.0.0.1:5017");
