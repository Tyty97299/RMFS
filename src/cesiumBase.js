// Cesium resolves its Workers, Assets, ThirdParty and Widgets folders from this global.
// It must be set before CesiumJS is evaluated (see also the inline script in index.html).
if (typeof window !== "undefined" && !window.CESIUM_BASE_URL) {
  window.CESIUM_BASE_URL = new URL("./cesium/", document.baseURI).href;
}
export {};
