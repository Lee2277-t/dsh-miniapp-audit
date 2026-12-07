const { formatDistance } = require('../../utils/format')

Page({
  data: {
    latitude: 0,
    longitude: 0,
    nearBy: [],
  },

  onLoad() {
    this.locate()
  },

  // 展示附近门店需要用户位置
  locate() {
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        this.setData({ latitude: res.latitude, longitude: res.longitude })
        this.loadNearBy()
      },
      fail: () => {},
    })
  },

  loadNearBy() {
    wx.request({
      url: getApp().globalData.apiBase + '/stores',
      success: (res) => this.setData({ nearBy: res.data }),
      fail: () => {},
    })
  },

  copyCoupon() {
    wx.getClipboardData({
      success: (res) => this.prefillCoupon(res.data),
    })
  },

  prefillCoupon(code) {
    wx.showToast({ title: code ? '已填入优惠码' : '没有可用的优惠码', icon: 'none' })
  },

  openFilter() {
    wx.showActionSheet({
      itemList: ['距离最近', '评分最高'],
      success: (res) => {
        const sort = res.tapIndex === 0 ? '距离最近' : '评分最高'
        wx.showModal({ title: '排序方式', content: sort, showCancel: false })
      },
      fail: () => {},
    })
  },

  distanceText(meters) {
    return formatDistance(meters)
  },
})
