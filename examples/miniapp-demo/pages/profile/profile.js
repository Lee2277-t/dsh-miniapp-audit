Page({
  data: {
    nickName: '',
    avatarUrl: '',
    poster: '',
  },

  login() {
    wx.getUserProfile({
      desc: '用于展示头像和昵称',
      success: (res) => this.setData({
        nickName: res.userInfo.nickName,
        avatarUrl: res.userInfo.avatarUrl,
      }),
      fail: () => {},
    })
  },

  savePoster() {
    wx.saveImageToPhotosAlbum({
      filePath: this.data.poster,
      success: () => wx.showToast({ title: '已保存到相册' }),
      fail: () => {},
    })
  },

  openContract() {
    wx.showModal({
      title: '用户协议',
      content: '演示项目，无实际条款。',
      showCancel: false,
      fail: () => {},
    })
  },
})
