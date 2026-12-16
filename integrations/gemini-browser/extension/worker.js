'use strict';

// A separate extension window survives while the user clicks Send in the original tab.
chrome.action.onClicked.addListener(tab => {
  if (!Number.isInteger(tab.id)) return;
  void chrome.windows.create({
    url: chrome.runtime.getURL('panel.html?tab=' + tab.id),
    width: 450, height: 755, type: 'popup', focused: true
  });
});

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'huajing' || port.sender?.id !== chrome.runtime.id
    || !port.sender.url?.startsWith(chrome.runtime.getURL('panel.html?tab='))) return port.disconnect();
  const host = chrome.runtime.connectNative('com.huajing.gemini');
  let closed = false;
  port.onDisconnect.addListener(() => { closed = true; host.disconnect(); });
  host.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (!closed) port.disconnect();
  });
  port.onMessage.addListener(request => host.postMessage(request));
  host.onMessage.addListener(reply => { if (!closed) port.postMessage(reply); });
});
