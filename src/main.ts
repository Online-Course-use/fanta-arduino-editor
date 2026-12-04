const app = document.querySelector("#app");

if (app) {
  const heading = document.createElement("h1");
  heading.textContent = "營隊程式碼編輯器";
  app.replaceChildren(heading);
}
