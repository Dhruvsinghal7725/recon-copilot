document.getElementById("dashboardBtn").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
  window.close();
});
