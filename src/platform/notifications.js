'use strict';

class DesktopNotifications {
  constructor({ Notification, icon, emit }) {
    this.Notification = Notification;
    this.icon = icon;
    this.emit = emit;
    this.records = new Map();
  }

  create(id, options = {}) {
    if (!this.Notification.isSupported()) return id;
    const previous = this.records.get(id);
    if (previous) {
      this.records.delete(id);
      previous.close();
    }
    const notification = new this.Notification({
      title: options.title,
      body: options.message || '',
      icon: this.icon
    });
    this.records.set(id, notification);
    notification.on('close', () => {
      if (this.records.get(id) === notification) this.records.delete(id);
    });
    notification.on('click', () => {
      if (this.records.get(id) !== notification) return;
      this.records.delete(id);
      try {
        notification.close();
      } finally {
        this.emit(id);
      }
    });
    notification.show();
    return id;
  }

  clear(id) {
    const notification = this.records.get(id);
    if (!notification) return false;
    this.records.delete(id);
    notification.close();
    return true;
  }
}

module.exports = { DesktopNotifications };
