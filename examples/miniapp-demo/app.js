App({
  globalData: {
    apiBase: 'https://api.example.com',
  },

  onLaunch() {
    if (wx.onNeedPrivacyAuthorization) {
      wx.onNeedPrivacyAuthorization((resolve) => {
        wx.showModal({
          title: '隐私保护提示',
          content: '请阅读并同意《用户隐私保护指引》后再使用相关功能。',
          success: (res) => {
            if (res.confirm) resolve({ event: 'agree' })
          },
        })
      })
    }
  },
})
