import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { lookup } from '../chinese';
import { ReferenceTracker } from '../tracker';

for (const pair of ['获取土壤湿度数据 huoqu/turang/shidu/shuju','初始化摄像头 chushihua/shexiangtou',
  '检测生菜生长状态 jiance/shengcai/shengzhang/zhuangtai','开启自动灌溉系统 kaiqi/zidong/guangai/xitong',
  '加载目标检测模型 jiazai/mubiao/jiance/moxing','判断设备是否在线 panduan/shebei/shifou/zaixian',
  '读取温湿度传感器 duqu/wenshidu/chuanganqi','重新连接重量银行执行生长长度处理 chongxin/lianjie/zhongliang/yinhang/zhixing/shengzhang/changdu/chuli',
  '通过协议获取传感器数据 tongguo/xieyi/huoqu/chuanganqi/shuju','当前温度为 dangqian/wendu/wei']) {
  const [source,expect] = pair.split(' ');
  test(source,()=>{
    const t = new ReferenceTracker(source,'');
    const result: string[] = [];
    while (t.text !== source) {
      const i = t.text.length;
      const m = lookup(t.gap(i))!;
      result.push(m.py);
      t.replace(i,'',m.word,{...t.next(i)!,content:m.word});
    }
    assert.equal(result.join('/'),expect);
    assert.ok(ReferenceTracker.restore(source,source,t.snapshot()));
  });
}
test('custom words and candidates',()=>{
  assert.equal(lookup('银行',{银行:'yinxing'})?.py,'yinxing');
  assert.equal(lookup('湿度',{},true)?.choices[0],'湿度');
  assert.ok(lookup('湿度',{},true)!.choices.includes('适度'));
  assert.equal(lookup('ABC中文'),undefined);
});
test('never cross a partial gap or insert arbitrary text',()=>{
  const t=new ReferenceTracker('土壤湿度','土壤湿度');
  t.replace(0,'土','');
  assert.equal(t.gap(0),'土');
  for (const content of ['土壤','错','']) assert.throws(()=>t.replace(0,'',content,{...t.next(0)!,content}));
});
