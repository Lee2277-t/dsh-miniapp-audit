Page({
  data: {
    topics: [],
  },

  onLoad() {
    this.setData({ topics: [{ id: 1, title: '新品上架' }, { id: 2, title: '会员日' }] })
  },
})
