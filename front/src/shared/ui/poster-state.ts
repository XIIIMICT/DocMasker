export const POSTER_STORAGE_KEY = "kashtanka.poster-theme";

export function posterBootstrap(): string {
    return `(function(){var p=false;try{p=localStorage.getItem("${POSTER_STORAGE_KEY}")==="on"}catch(e){}document.documentElement.dataset.poster=p?"on":"off"})()`;
}
