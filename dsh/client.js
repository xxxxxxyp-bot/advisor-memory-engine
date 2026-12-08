window.__ModuleLoader__.load({
  id: 'advisor-memory-engine',
  factory(require) {
    const h = require('react').createElement;
    const id = 'advisor-memory';
    return {name:id, inject:['slots'], apply(ctx) {
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
        {name:'sidebar.panellist', id, order:45, label:() => '导师审稿记忆'},
        () => h('span', null, '审')));
      ctx.slots.inject('main', () => ctx.slots.register({name:'main', key:id},
        () => h('iframe', {src:'/advisor-memory/viewer', title:'导师审稿图谱',
          style:{width:'100%',height:'100%',border:0}})));
    }};
  }
});
