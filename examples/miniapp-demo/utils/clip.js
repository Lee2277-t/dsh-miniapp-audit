const COUPON_KEY = 'demo.coupon'

function readCoupon() {
  wx.getClipboardData({
    success: (res) => wx.setStorageSync(COUPON_KEY, res.data),
  })
}

function copyText(text) {
  wx.setClipboardData({
    data: text,
    success: () => wx.showToast({ title: '已复制', icon: 'none' }),
  })
}

module.exports = { readCoupon, copyText }
