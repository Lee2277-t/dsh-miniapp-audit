Page({
  data: {
    cacheSize: '0 KB',
  },

  clearCache() {
    wx.clearStorageSync()
    this.setData({ cacheSize: '0 KB' })
    wx.showToast({ title: '已清理', icon: 'success' })
  },
})
