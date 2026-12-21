package local.typist;
import java.util.Properties;

public final class ChineseTest {
    public static void main(String[] args) {
        var prefs=new Properties();
        String source="获取土壤湿度数据重新连接银行生长传感器";
        var tracker=new ReferenceTracker(source,"");
        for(String py:"huoqu turang shidu shuju chongxin lianjie yinhang shengzhang chuanganqi".split(" ")) {
            int at=tracker.text().length();
            Chinese.Word w=Chinese.lookup(tracker.gap(at),prefs);
            if(w==null || !w.py().equals(py)) throw new AssertionError(py);
            tracker.replace(at,"",w.text(),new ReferenceTracker.Plan(at,at,w.text()));
        }
        if(!source.equals(tracker.text())) throw new AssertionError("roundtrip");
        tracker.replace(0,"获","",null);
        if(!tracker.gap(0).equals("获")) throw new AssertionError("gap");
        try {
            tracker.replace(0,"","获取",new ReferenceTracker.Plan(0,0,"获取"));
            throw new AssertionError("crossed a boundary");
        } catch(IllegalStateException expected) { }
        prefs.setProperty("银行","yinxing");
        if(!Chinese.lookup("银行",prefs).py().equals("yinxing")) throw new AssertionError("custom");
        if(!Chinese.choices(Chinese.lookup("湿度",prefs),prefs).contains("适度")) throw new AssertionError("choices");
        System.out.println("Chinese: 14 checks passed");
    }
}
