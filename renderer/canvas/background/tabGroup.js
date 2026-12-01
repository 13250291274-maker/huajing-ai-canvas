import { KeyedSerialQueue } from "./serialQueue.js";

export const TASK_TAB_GROUP_TITLE = "GPT \u8282\u70B9\u4EFB\u52A1";
export class TaskTabGrouper {
  constructor(tabs, tabGroups) {
    this.tabs = tabs;
    this.tabGroups = tabGroups;
  }
  windowWrites = new KeyedSerialQueue();
  async group(tabId) {
    const tab = await this.tabs.get(tabId);
    if (tab.windowId === void 0) return;
    await this.windowWrites.run(String(tab.windowId), async () => {
      const matchingGroups = await this.tabGroups.query({
        windowId: tab.windowId,
        title: TASK_TAB_GROUP_TITLE
      });
      const existing = matchingGroups[0];
      const groupId = await this.tabs.group(
        existing ? { groupId: existing.id, tabIds: tabId } : { tabIds: tabId }
      );
      await this.tabGroups.update(groupId, {
        title: TASK_TAB_GROUP_TITLE,
        color: "blue",
        collapsed: true
      });
    });
  }
}

