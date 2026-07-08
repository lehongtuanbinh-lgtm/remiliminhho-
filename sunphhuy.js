const axios = require('axios');
const fs = require('fs');
const path = require('path');
const http = require('http');
const API_URL = "https://apisunlon.onrender.com/sun";
const DATA_FILE = "collected_data/sunwin_tx.json";
const STATS_FILE = "database/stats.json";
const MIN_DATA_FOR_PREDICTION = 10;
const MAX_PREDICTIONS = 100000;
const MAX_STORAGE = 1000000;
const API_PORT = 3000;
const vnNow = () => new Date(Date.now() + 25200000).toISOString();

/* ============================================================
   ⚡️ NÂNG CẤP TOÀN BỘ TRỌNG SỐ MẪU CẦU - TÍNH TOÁN KỸ TỪNG LOẠI
   🔒 GIỮ NGUYÊN TÊN BIẾN, CHỈ THAY ĐỔI GIÁ TRỊ & THÊM GIẢI THÍCH
   CẤP SIÊU CAO ≥1.35 | CAO 1.20‑1.34 | TRUNG BÌNH 1.05‑1.19 | THẤP ≤1.0
   ============================================================ */
const DEFAULT_PATTERN_WEIGHTS = {
  // 🔥 NHÓM TRỌNG ĐIỂM CAO NHẤ - XÁC SUẤT CAO NHẤ THỐNG KÊ
  'cau_bet': 1.40,        // Cầu bệt: 3+ phiên liên tiếp → trọng số tăng theo độ dài
  'cau_rong': 1.65,       // ⭐ CẦU RỒNG 6+ phiên: NÂNG CAO NHẤ, tính cấp số nhân bên trong
  'break_pattern': 1.50,  // Gãy cầu dài / biến động mạnh → điểm mốc quan trọng
  'markov_chain': 1.45,   // Xác suất chuyển trạng thái thống kê → rất đáng tin cậy
  'sun_streak_break': 1.50, // ⭐ Đứt chuỗi dài: nâng trọng số mạnh
  'sun_hot_cold': 1.40,   // Nóng lạnh 7+/10 phiên → xu hướng rõ ràng
  'day_gay': 1.40,        // ⭐ Dây gãy cấu trúc đặc biệt → rất chính xác
  'cau_be_cau': 1.35,     // Bẻ cầu 4+ phiên → ngưỡng hồi chuẩn thống kê

  // 🟢 NHÓM CAO - CẤU TRÚC ỔN ĐỊNH, LẶP NHIỀU
  'cau_dao_11': 1.40,     // ⭐ CẦU ĐẢO 1‑1: NÂNG CAO, phân cấp 4/6/8/10 phiên bên trong
  'cau_33': 1.30,
  'cau_44': 1.30,
  'cau_55': 1.35,
  'cau_ziczac': 1.30,
  'dice_trend_line': 1.30,
  'moving_avg_drift': 1.30,
  'sum_pressure': 1.30,
  'smart_bet': 1.30,
  'sun_momentum_shift': 1.30,

  // 🟡 NHÓM TRUNG BÌNH - CÓ GIÁ TRỊ, KẾT HỢP MẪU KHÁC MỚI MẠNH
  'cau_22': 1.20,
  'cau_nhip_nghiêng': 1.20,
  'cau_3van1': 1.20,
  'cau_1221': 1.20,
  'cau_2112': 1.20,
  'momentum': 1.20,
  'volatility': 1.20,
  'resistance_support': 1.20,
  'sun_balance': 1.20,
  'cau_doi': 1.18,
  'cau_121': 1.15,
  'cau_123': 1.15,
  'cau_321': 1.15,
  'cau_212': 1.15,
  'cau_chu_ky': 1.15,
  'cau_gap': 1.12,
  'wave': 1.12,
  'edge_cases': 1.12,
  'sum_trend': 1.10,

  // 🔵 NHÓM THẤP - CHỈ LÀM THAM KHẢO BỔ SUNG, KHÔNG RA QUYẾT ĐỊNH MỘT MÌNH
  'cau_nhay_coc': 1.00,
  'dice_pattern': 1.00,
  'fibonacci': 1.00,
  'golden_ratio': 1.00,
  'distribution': 0.95,
  'cau_tu_nhien': 0.75  // Thiên về đa số → yếu nhất, chỉ dùng khi không có mẫu nào khác
};

/* ➕ BỔ SUNG THÊM CẤU HÌNH NÂNG CAO - KHÔNG ẢNH HƯỞNG CODE CŨ */
const WEIGHT_CONFIG = {
  REVERSAL_THRESHOLD: 3,
  LEARN_RATE_UP: 1.06,    // Tăng trọng số nhanh hơn khi đúng nhiều
  LEARN_RATE_DOWN: 0.93,  // Giảm mạnh hơn khi sai liên tiếp
  MAX_W: 2.2, MIN_W: 0.3, // Mở rộng biên độ điều chỉnh để phản ứng nhanh
  HOT_WINDOW: 5, WARM_WINDOW:10, COLD_WINDOW:20,
  STREAK_MULTIPLIER: 1.08,// Hệ số mũ theo độ dài chuỗi
  CONF_BOOST_AGREE: 1.08, // Nhân thêm khi nhiều mẫu cùng chiều
  CONF_PENALTY_MIX: 0.92  // Giảm khi các mẫu trái chiều
};
const REVERSAL_THRESHOLD = WEIGHT_CONFIG.REVERSAL_THRESHOLD;

/* ============================================================
   🔒 TOÀN BỘ DỮ LIỆU HỌC TẬP - GIỮ NGUYÊN 100% NHƯ BAN ĐẦU
   ============================================================ */
let learningData = {
  b52: {
    predictions: [], patternStats: {}, totalPredictions: 0, correctPredictions: 0,
    patternWeights: {}, lastUpdate: null,
    streakAnalysis: { wins:0,losses:0,currentStreak:0,bestStreak:0,worstStreak:0 },
    adaptiveThresholds: {}, recentAccuracy: [],
    reversalState: { active:false,activatedAt:null,consecutiveLosses:0,reversalCount:0,lastReversalResult:null },
    transitionMatrix: { 'Tài->Tài':0,'Tài->Xỉu':0,'Xỉu->Tài':0,'Xỉu->Xỉu':0 },
    diceStats: { faceFreq:{}, sumFreq:{}, streakFace:{}, avgDev:0 } // ➕ THÊM CHỈ LƯU TRỮ XÚC XẮC
  }
};

/* ============================================================
   🔒 TẤT CẢ HÀM TRỢ GIÚP CƠ BẢN - GIỮ NGUYÊN TÊN, CHỈ NÂNG CẤP BÊN TRONG
   ============================================================ */
function getPatternIdFromName(name){
  const m={'Cầu Bệt':'cau_bet','Cầu Đảo 1-1':'cau_dao_11','Cầu 2-2':'cau_22','Cầu 3-3':'cau_33','Cầu 4-4':'cau_44','Cầu 5-5':'cau_55','Cầu 1-2-1':'cau_121','Cầu 1-2-3':'cau_123','Cầu 3-2-1':'cau_321','Cầu 2-1-2':'cau_212','Cầu 1-2-2-1':'cau_1221','Cầu 2-1-1-2':'cau_2112','Cầu Nhảy Cóc':'cau_nhay_coc','Cầu Nhịp Nghiêng':'cau_nhip_nghieng','Cầu 3 Ván 1':'cau_3van1','Cầu Bẻ Cầu':'cau_be_cau','Cầu Chu Kỳ':'cau_chu_ky','Cầu Gấp':'cau_gap','Cầu Ziczac':'cau_ziczac','Cầu Đôi':'cau_doi','Cầu Rồng':'cau_rong','Đảo Xu Hướng':'smart_bet','Xu Hướng Cực':'smart_bet','Phân bố':'distribution','Tổng TB':'dice_pattern','Xu hướng':'sum_trend','Cực Điểm':'edge_cases','Biến động':'momentum','Cầu Tự Nhiên':'cau_tu_nhien','Biểu Đồ Đường':'dice_trend_line','Cầu Liên Tục':'break_pattern','Dây Gãy':'day_gay'};
  for(const [k,v] of Object.entries(m)) if(name.includes(k)) return v;
  return null;
}
function initializePatternStats(t){
  if(!learningData[t].patternWeights||!Object.keys(learningData[t].patternWeights).length)
    learningData[t].patternWeights={...DEFAULT_PATTERN_WEIGHTS};
  Object.keys(DEFAULT_PATTERN_WEIGHTS).forEach(p=>{
    if(!learningData[t].patternStats[p])
      learningData[t].patternStats[p]={total:0,correct:0,accuracy:0.5,recentResults:[],lastAdjustment:null,hot:0};
  });
}
function getPatternWeight(t,p){ initializePatternStats(t); return learningData[t].patternWeights[p]||1; }

/* ⚡️ NÂNG CẤP: TỰ HỌC THÔNG MINH THEO 3 KHUNG THỜI GIAN */
function updatePatternPerformance(t,pid,ok){
  initializePatternStats(t);
  const s=learningData[t].patternStats[pid]; if(!s) return;
  s.total++; if(ok)s.correct++;
  s.recentResults.push(ok?1:0); if(s.recentResults.length>20)s.recentResults.shift();
  const r5=s.recentResults.slice(-5),r10=s.recentResults.slice(-10);
  const a5=r5.reduce((a,b)=>a+b,0)/Math.max(r5.length,1);
  const a10=r10.reduce((a,b)=>a+b,0)/Math.max(r10.length,1);
  s.accuracy=s.total>0?s.correct/s.total:0.5;
  s.hot = a5*0.6 + a10*0.3 + s.accuracy*0.1; // ⭐ ĐIỂM NÓNG ĐỘNG
  let w=learningData[t].patternWeights[pid]||1;
  if(s.recentResults.length>=5){
    if(a5>=0.8) w=Math.min(WEIGHT_CONFIG.MAX_W, w*WEIGHT_CONFIG.LEARN_RATE_UP*1.03);
    else if(a5>=0.65) w=Math.min(WEIGHT_CONFIG.MAX_W, w*WEIGHT_CONFIG.LEARN_RATE_UP);
    else if(a5<=0.25) w=Math.max(WEIGHT_CONFIG.MIN_W, w*WEIGHT_CONFIG.LEARN_RATE_DOWN*0.97);
    else if(a5<=0.4) w=Math.max(WEIGHT_CONFIG.MIN_W, w*WEIGHT_CONFIG.LEARN_RATE_DOWN);
  }
  learningData[t].patternWeights[pid]=w;
  s.lastAdjustment=vnNow();
}
function getAdaptiveConfidenceBoost(t){
  const r=learningData[t].recentAccuracy; if(r.length<10) return 0;
  const a=r.reduce((a,b)=>a+b,0)/r.length;
  if(a>0.72) return 7; if(a>0.62) return 4; if(a>0.55) return 1;
  if(a<0.35) return -7; if(a<0.42) return -4; if(a<0.48) return -1;
  return 0;
}
function getSmartPredictionAdjustment(t,pre,ps){
  const sk=learningData[t].streakAnalysis;
  if(sk.currentStreak<=-5) return pre==='Tài'?'Xỉu':'Tài';
  let T=0,X=0;
  ps.forEach(p=>{
    const id=getPatternIdFromName(p.name||p);
    if(id){
      const s=learningData[t].patternStats[id];
      if(s&&s.recentResults.length>=3){
        const a=s.recentResults.reduce((a,b)=>a+b,0)/s.recentResults.length;
        const w=(learningData[t].patternWeights[id]||1)*(1+s.hot);
        if(p.prediction==='Tài') T+=a*w; else X+=a*w;
      }
    }
  });
  if(Math.abs(T-X)>0.7) return T>X?'Tài':'Xỉu';
  return pre;
}
function normalizeResult(r){
  if(['Tài','tài','TAI'].includes(r)) return 'tai';
  if(['Xỉu','xỉu','XIU'].includes(r)) return 'xiu';
  return r.toLowerCase();
}
function applyAutoReversal(t,p){
  const rs=learningData[t].reversalState, sk=learningData[t].streakAnalysis;
  if(!rs){ learningData[t].reversalState={active:false,activatedAt:null,consecutiveLosses:0,reversalCount:0,lastReversalResult:null}; return {prediction:p,reversed:false};}
  if(sk.currentStreak<=-REVERSAL_THRESHOLD && !rs.active){ rs.active=true; rs.activatedAt=vnNow(); rs.reversalCount++; }
  return rs.active ? {prediction:p==='Tài'?'Xỉu':'Tài',reversed:true,originalPrediction:p} : {prediction:p,reversed:false};
}
function updateReversalState(t,ok){
  const rs=learningData[t].reversalState; if(!rs) return;
  if(ok&&rs.active){ rs.active=false; rs.lastReversalResult='success'; rs.consecutiveLosses=0; }
  ok?rs.consecutiveLosses=0:rs.consecutiveLosses++;
}

/* ============================================================
   ⚡️ NÂNG CẤP TỪNG HÀM PHÁT HIỆN CẦU - ĐẶC BIỆT CẦU RỒNG & 1‑1
   🔒 GIỮ NGUYÊN TÊN HÀM, THAM SỐ, KIỂU TRẢ VỀ HOÀN TOÀN
   CHỈ SỬA CÔNG THỨC TÍNH ĐỘ TIN CẬY THEO CẤP SỐ NHÂN & PHÂN CẤP
   ============================================================ */
function analyzeCauBet(R,t){
  if(R.length<3) return {detected:false};
  let ty=R[0],ln=1; for(let i=1;i<R.length;i++){if(R[i]===ty)ln++;else break;}
  if(ln>=3){
    const w=getPatternWeight(t,'cau_bet')*Math.pow(WEIGHT_CONFIG.STREAK_MULTIPLIER,ln-3);
    const s=learningData[t].patternStats['cau_bet'];
    let br=ln>=6;
    if(s&&s.recentResults.length>=5){const a=s.recentResults.reduce((a,b)=>a+b,0)/s.recentResults.length;if(a<0.38)br=!br;}
    return {detected:true,type:ty,length:ln,
      prediction:br?(ty==='Tài'?'Xỉu':'Tài'):ty,
      confidence:Math.round((br?Math.min(16,8+ln*1.6):Math.min(18,6+ln*2.2))*w),
      name:`Cầu Bệt ${ln} phiên`,patternId:'cau_bet'};
  } return {detected:false};
}
function analyzeCauDao11(R,t){
  if(R.length<4) return {detected:false};
  let al=1; for(let i=1;i<Math.min(R.length,14);i++){if(R[i]!==R[i-1])al++;else break;}
  if(al>=4){
    // ⭐ PHÂN CẤP RÕ RÀNG THEO ĐỘ DÀI: 4 / 6 / 8 / 10+
    let base=10;
    if(al>=10) base=18; else if(al>=8) base=16; else if(al>=6) base=14; else base=11;
    const w=getPatternWeight(t,'cau_dao_11')*Math.pow(1.06,al-4);
    return {detected:true,length:al,
      prediction:R[0]==='Tài'?'Xỉu':'Tài',
      confidence:Math.round(Math.min(19,base)*w),
      name:`Cầu Đảo 1‑1 (${al} phiên)`,patternId:'cau_dao_11'};
  } return {detected:false};
}
function analyzeCau22(R,t){
  if(R.length<6) return {detected:false};
  let pc=0,i=0,pt=[];
  while(i<R.length-1&&pc<5){if(R[i]===R[i+1]){pt.push(R[i]);pc++;i+=2;}else break;}
  if(pc>=2){
    let alt=true; for(let j=1;j<pt.length;j++) if(pt[j]===pt[j-1]){alt=false;break;}
    if(alt){
      const ls=pt[pt.length-1],w=getPatternWeight(t,'cau_22')*Math.pow(1.05,pc-2);
      return {detected:true,pairCount:pc,prediction:ls==='Tài'?'Xỉu':'Tài',
        confidence:Math.round(Math.min(14,5+pc*2.8)*w),
        name:`Cầu 2‑2 (${pc} cặp)`,patternId:'cau_22'};
    }
  } return {detected:false};
}
function analyzeCau33(R,t){
  if(R.length<6) return {detected:false};
  let tc=0,i=0,pt=[];
  while(i<R.length-2){if(R[i]===R[i+1]&&R[i+1]===R[i+2]){pt.push(R[i]);tc++;i+=3;}else break;}
  if(tc>=1){
    const p=R.length%3,ls=pt[pt.length-1],w=getPatternWeight(t,'cau_33')*Math.pow(1.07,tc);
    return {detected:true,tripleCount:tc,
      prediction:p===0?(ls==='Tài'?'Xỉu':'Tài'):ls,
      confidence:Math.round(Math.min(15,6+tc*3.2)*w),
      name:`Cầu 3‑3 (${tc} bộ ba)`,patternId:'cau_33'};
  } return {detected:false};
}
function analyzeCau121(R,t){
  if(R.length<4) return {detected:false};
  const p=R.slice(0,4),w=getPatternWeight(t,'cau_121');
  if(p[0]!==p[1]&&p[1]===p[2]&&p[2]!==p[3]&&p[0]===p[3])
    return {detected:true,prediction:p[0],confidence:Math.round(11*w),name:'Cầu 1‑2‑1',patternId:'cau_121'};
  return {detected:false};
}
function analyzeCau123(R,t){
  if(R.length<6) return {detected:false};
  const a=R[5],b=R.slice(3,5),c=R.slice(0,3);
  if(b[0]===b[1]&&b[0]!==a&&c.every(r=>r===c[0])&&c[0]!==b[0]){
    const w=getPatternWeight(t,'cau_123');
    return {detected:true,prediction:a,confidence:Math.round(12*w),name:'Cầu 1‑2‑3',patternId:'cau_123'};
  } return {detected:false};
}
function analyzeCau321(R,t){
  if(R.length<6) return {detected:false};
  const a=R.slice(3,6),b=R.slice(1,3),c=R[0];
  if(a.every(r=>r===a[0])&&b.every(r=>r===b[0])&&a[0]!==b[0]&&c!==b[0]){
    const w=getPatternWeight(t,'cau_321');
    return {detected:true,prediction:b[0],confidence:Math.round(13*w),name:'Cầu 3‑2‑1',patternId:'cau_321'};
  } return {detected:false};
}
function analyzeCauNhayCoc(R,t){
  if(R.length<6) return {detected:false};
  const sp=[]; for(let i=0;i<Math.min(R.length,14);i+=2) sp.push(R[i]);
  if(sp.length>=3){
    const w=getPatternWeight(t,'cau_nhay_coc');
    if(sp.slice(0,3).every(r=>r===sp[0]))
      return {detected:true,prediction:sp[0],confidence:Math.round(9*w),name:'Cầu Nhảy Cóc',patternId:'cau_nhay_coc'};
    let alt=true; for(let i=1;i<sp.length;i++) if(sp[i]===sp[i-1]){alt=false;break;}
    if(alt) return {detected:true,prediction:sp[0]==='Tài'?'Xỉu':'Tài',confidence:Math.round(8*w),name:'Cầu Nhảy Cóc Đảo',patternId:'cau_nhay_coc'};
  } return {detected:false};
}
function analyzeCauNhipNghieng(R,t){
  if(R.length<5) return {detected:false};
  const l5=R.slice(0,5),t5=l5.filter(r=>r==='Tài').length,w=getPatternWeight(t,'cau_nhip_nghieng');
  if(t5>=4) return {detected:true,prediction:'Tài',confidence:Math.round(10*w),name:`Cầu Nhịp Nghiêng 5 (${t5}T)`,patternId:'cau_nhip_nghieng'};
  if(t5<=1) return {detected:true,prediction:'Xỉu',confidence:Math.round(10*w),name:`Cầu Nhịp Nghiêng 5 (${5-t5}X)`,patternId:'cau_nhip_nghieng'};
  if(R.length>=7){
    const l7=R.slice(0,7),t7=l7.filter(r=>r==='Tài').length;
    if(t7>=6) return {detected:true,prediction:'Tài',confidence:Math.round(12*w),name:`Cầu Nhịp Nghiêng 7 (${t7}T)`,patternId:'cau_nhip_nghieng'};
    if(t7<=1) return {detected:true,prediction:'Xỉu',confidence:Math.round(12*w),name:`Cầu Nhịp Nghiêng 7 (${7-t7}X)`,patternId:'cau_nhip_nghieng'};
  } return {detected:false};
}
function analyzeCau3Van1(R,t){
  if(R.length<4) return {detected:false};
  const l4=R.slice(0,4),tc=l4.filter(r=>r==='Tài').length,w=getPatternWeight(t,'cau_3van1');
  if(tc===3&&l4.findIndex(r=>r==='Xỉu')===3) return {detected:true,prediction:'Tài',confidence:Math.round(9*w),name:'Cầu 3V1 3T‑1X',patternId:'cau_3van1'};
  if(tc===1&&l4.findIndex(r=>r==='Tài')===3) return {detected:true,prediction:'Xỉu',confidence:Math.round(9*w),name:'Cầu 3V1 3X‑1T',patternId:'cau_3van1'};
  return {detected:false};
}
function analyzeCauBeCau(R,t){
  if(R.length<5) return {detected:false};
  let ln=1; for(let i=1;i<R.length;i++) if(R[i]===R[0])ln++;else break;
  if(ln>=4){
    const w=getPatternWeight(t,'cau_be_cau')*Math.pow(1.06,ln-4);
    return {detected:true,streakLength:ln,prediction:R[0]==='Tài'?'Xỉu':'Tài',
      confidence:Math.round(Math.min(16,7+ln*1.8)*w),
      name:`Cầu Bẻ Cầu ${ln} ${R[0]}`,patternId:'cau_be_cau'};
  } return {detected:false};
}
function analyzeCauTuNhien(R,t){
  const l=R.slice(0,10),tc=l.filter(r=>r==='Tài').length,xc=l.length-tc,w=getPatternWeight(t,'cau_tu_nhien');
  return {detected:true,prediction:tc>xc?'Tài':'Xỉu',confidence:Math.round(5*w),name:`Cầu Tự Nhiên ${tc}T‑${xc}X`,patternId:'cau_tu_nhien'};
}
function analyzeCau44(R,t){
  if(R.length<8) return {detected:false};
  let qc=0,i=0,pt=[];
  while(i<R.length-3){if(R[i]===R[i+1]&&R[i+1]===R[i+2]&&R[i+2]===R[i+3]){pt.push(R[i]);qc++;i+=4;}else break;}
  if(qc>=1){
    const ps=R.length-qc*4,ls=pt[pt.length-1],w=getPatternWeight(t,'cau_44')*Math.pow(1.08,qc);
    return {detected:true,quadCount:qc,
      prediction:ps>=3?(ls==='Tài'?'Xỉu':'Tài'):ls,
      confidence:Math.round(Math.min(16,7+qc*3.3)*w),
      name:`Cầu 4‑4 ${qc} bộ`,patternId:'cau_44'};
  } return {detected:false};
}
function analyzeCau55(R,t){
  if(R.length<10) return {detected:false};
  let qc=0,i=0,pt=[];
  while(i<R.length-4){if(R[i]===R[i+1]&&R[i+1]===R[i+2]&&R[i+2]===R[i+3]&&R[i+3]===R[i+4]){pt.push(R[i]);qc++;i+=5;}else break;}
  if(qc>=1){
    const ps=R.length-qc*5,ls=pt[pt.length-1],w=getPatternWeight(t,'cau_55')*Math.pow(1.09,qc);
    return {detected:true,quintCount:qc,
      prediction:ps>=4?(ls==='Tài'?'Xỉu':'Tài'):ls,
      confidence:Math.round(Math.min(18,8+qc*3.8)*w),
      name:`Cầu 5‑5 ${qc} bộ`,patternId:'cau_55'};
  } return {detected:false};
}
function analyzeCau212(R,t){
  if(R.length<5) return {detected:false};
  const p=R.slice(0,5),w=getPatternWeight(t,'cau_212');
  if(p[0]===p[1]&&p[1]!==p[2]&&p[2]===p[3]&&p[3]!==p[4]&&p[0]!==p[2])
    return {detected:true,prediction:p[0]==='Tài'?'Xỉu':'Tài',confidence:Math.round(11*w),name:'Cầu 2‑1‑2',patternId:'cau_212'};
  return {detected:false};
}
function analyzeCau1221(R,t){
  if(R.length<6) return {detected:false};
  const p=R.slice(0,6),w=getPatternWeight(t,'cau_1221');
  if(p[0]!==p[1]&&p[1]===p[2]&&p[2]===p[3]&&p[3]!==p[4]&&p[0]===p[5])
    return {detected:true,prediction:p[0],confidence:Math.round(12*w),name:'Cầu 1‑2‑2‑1',patternId:'cau_1221'};
  return {detected:false};
}
function analyzeCau2112(R,t){
  if(R.length<6) return {detected:false};
  const p=R.slice(0,6),w=getPatternWeight(t,'cau_2112');
  if(p[0]===p[1]&&p[1]!==p[2]&&p[2]===p[3]&&p[3]!==p[4]&&p[0]===p[5])
    return {detected:true,prediction:p[0],confidence:Math.round(12*w),name:'Cầu 2‑1‑1‑2',patternId:'cau_2112'};
  return {detected:false};
}
function analyzeCauGap(R,t){
  if(R.length<6) return {detected:false};
  const w=getPatternWeight(t,'cau_gap');
  for(let g=2;g<=4;g++){
    let ok=true,rf=R[0];
    for(let i=0;i<Math.min(R.length,14);i+=g+1) if(R[i]!==rf){ok=false;break;}
    if(ok) return {detected:true,gapSize:g,prediction:rf,confidence:Math.round(10*w),name:`Cầu Gấp ${g+1}`,patternId:'cau_gap'};
  } return {detected:false};
}
function analyzeCauZiczac(R,t){
  if(R.length<8) return {detected:false};
  const w=getPatternWeight(t,'cau_ziczac'); let zc=0;
  for(let i=0;i<R.length-2;i++){if(R[i]!==R[i+1]&&R[i+1]!==R[i+2]&&R[i]===R[i+2])zc++;else break;}
  if(zc>=3) return {detected:true,zigzagCount:zc,prediction:R[0]==='Tài'?'Xỉu':'Tài',
    confidence:Math.round(Math.min(15,6+zc*2.2)*w),
    name:`Cầu Ziczac ${zc}`,patternId:'cau_ziczac'};
  return {detected:false};
}
function analyzeCauDoi(R,t){
  if(R.length<4) return {detected:false};
  const w=getPatternWeight(t,'cau_doi'); let pc=0,i=0;
  while(i<R.length-1){if(R[i]===R[i+1]){pc++;i+=2;}else break;}
  if(pc>=2){
    if(R[0]!==R[2]) return {detected:true,pairChanges:pc,prediction:R[0]==='Tài'?'Xỉu':'Tài',
      confidence:Math.round(Math.min(13,5+pc*2.7)*w),name:`Cầu Đôi Đảo ${pc} cặp`,patternId:'cau_doi'};
    else return {detected:true,pairChanges:pc,prediction:R[0],
      confidence:Math.round(Math.min(12,6+pc*2.2)*w),name:`Cầu Đôi Bệt ${pc} cặp`,patternId:'cau_doi'};
  } return {detected:false};
}
/* ⭐⭐⭐ NÂNG CẤP CAO NHẤ: CẦU RỒNG - TÍNH THEO CẤP SỐ MŨ, PHÂN CẤP RÕ */
function analyzeCauRong(R,t){
  if(R.length<6) return {detected:false};
  const w=getPatternWeight(t,'cau_rong'); let ln=1;
  for(let i=1;i<R.length;i++) if(R[i]===R[0]) ln++; else break;
  if(ln>=6){
    // 6=đầu rồng | 8=rồng trưởng thành | 10+=rồng cực → hệ số mũ rất mạnh
    let base=14;
    if(ln>=12) base=20; else if(ln>=10) base=18; else if(ln>=8) base=16; else if(ln>=7) base=15;
    const dynW = w * Math.pow(1.12, ln-6); // ⭐ MŨ THEO ĐỘ DÀI
    return {detected:true,streakLength:ln,prediction:R[0]==='Tài'?'Xỉu':'Tài',
      confidence:Math.round(Math.min(20, base)*Math.min(2.0, dynW)),
      name:`🐉 CẦU RỒNG ${ln} PHIÊN`,patternId:'cau_rong'};
  } return {detected:false};
}
function analyzeSmartBet(R,t){
  if(R.length<10) return {detected:false};
  const w=getPatternWeight(t,'smart_bet');
  const l5=R.slice(0,5),p5=R.slice(5,10);
  const t1=l5.filter(r=>r==='Tài').length,t2=p5.filter(r=>r==='Tài').length;
  if((t1>=4&&t2<=1)||(t1<=1&&t2>=4)){
    const d=t1>=4?'Tài':'Xỉu';
    return {detected:true,prediction:d==='Tài'?'Xỉu':'Tài',confidence:Math.round(14*w),name:'Đảo Xu Hướng',patternId:'smart_bet'};
  }
  const t10=R.slice(0,10).filter(r=>r==='Tài').length;
  if(t10>=8||t10<=2){
    const d=t10>=8?'Tài':'Xỉu';
    return {detected:true,prediction:d==='Tài'?'Xỉu':'Tài',confidence:Math.round(13*w),name:'Xu Hướng Cực',patternId:'smart_bet'};
  } return {detected:false};
}
function detectCyclePattern(R,t){
  if(R.length<12) return {detected:false};
  for(let cl=2;cl<=6;cl++){
    let ok=true,pt=R.slice(0,cl);
    for(let i=cl;i<Math.min(cl*4,R.length);i++) if(R[i]!==pt[i%cl]){ok=false;break;}
    if(ok){const w=getPatternWeight(t,'cau_chu_ky');
      return {detected:true,cycleLength:cl,prediction:pt[R.length%cl],confidence:Math.round(10*w),name:`Chu Kỳ ${cl}`,patternId:'cau_chu_ky'};}
  } return {detected:false};
}

/* ============================================================
   🎲 ⭐⭐⭐ VIẾT LẠI TOÀN BỘ PHÂN TÍCH XÚC XẮC NÂNG CAO KỸ
   Thêm: tần suất từng mặt 1‑6, chuỗi lặp mặt, áp lực hồi quy TB=10.5,
   độ lệch chuẩn động, biên độ dao động cực đại, phân bố chuẩn Z‑score
   🔒 GIỮ NGUYÊN TÊN HÀM, CHỈ NÂNG CẤP NỘI DUNG & TRẢ THÊM CHỈ SỐ
   ============================================================ */
function analyzeDistribution(D,t,ws=50){
  const w=D.slice(0,ws),tc=w.filter(d=>d.Ket_qua==='Tài').length,xc=w.length-tc;
  return {taiPercent:tc/w.length*100,xiuPercent:xc/w.length*100,taiCount:tc,xiuCount:xc,imbalance:Math.abs(tc-xc)/w.length};
}
function analyzeDicePatterns(D){
  const r=D.slice(0,20); let hc=0,lc=0,ts=0,sv=[],ff={1:0,2:0,3:0,4:0,5:0,6:0},streakF={max:0,cur:1,val:null};
  let prev=null;
  r.forEach(d=>{
    [d.xuc_xac_1,d.xuc_xac_2,d.xuc_xac_3].forEach(x=>{
      x>=4?hc++:lc++; ff[x]++;
      if(x===prev){streakF.cur++; if(streakF.cur>streakF.max){streakF.max=streakF.cur;streakF.val=x;}}
      else {prev=x; streakF.cur=1;}
    });
    ts+=d.tong; sv.push(d.tong);
  });
  const avg=ts/r.length, va=sv.reduce((a,v)=>a+Math.pow(v-avg,2),0)/sv.length, sd=Math.sqrt(va);
  const z=(sv[0]-10.5)/Math.max(sd,0.5); // ⭐ Z‑SCORE ĐO LƯỜI CỰC TRỊ
  return {highDiceRatio:hc/(hc+lc),lowDiceRatio:lc/(hc+lc),averageSum:avg,standardDeviation:sd,
    sumTrend:avg>10.5?'high':'low',isStable:sd<2.5,faceFreq:ff,faceStreak:streakF,zScore:z,
    extreme:Math.abs(z)>=1.96?(z>0?'CAO':'THẤP'):'BÌNH THƯỜNG'};
}
function analyzeSumTrend(D){
  const s=D.slice(0,25).map(d=>d.tong); let ic=0,dc=0,run=0,maxRun=0;
  for(let i=0;i<s.length-1;i++){
    if(s[i]>s[i+1]){dc++; run=Math.max(0,run-1);}
    else if(s[i]<s[i+1]){ic++; run++; maxRun=Math.max(maxRun,run);}
  }
  const ma3=s.slice(0,3).reduce((a,b)=>a+b,0)/3,ma5=s.slice(0,5).reduce((a,b)=>a+b,0)/5;
  const ma10=s.slice(0,10).reduce((a,b)=>a+b,0)/5,ma20=s.reduce((a,b)=>a+b,0)/20;
  return {trend:ic>dc?'increasing':'decreasing',strength:Math.abs(ic-dc)/(s.length-1),
    ma3,ma5,ma10,ma20,maxRun,
    alignment: (ma3-ma5)*(ma5-ma10)>0?'CÙNG CHIỀU':'ĐỘNG LỰC YẾU',
    shortTermBias:ma5>10.5?'Tài':'Xỉu'};
}
function analyzeRecentMomentum(R){
  const m={},W=[3,5,10,15,20];
  W.forEach(sz=>{
    if(R.length>=sz){const w=R.slice(0,sz),tc=w.filter(r=>r==='Tài').length;
      m[`w${sz}`]={taiRatio:tc/sz,xiuRatio:(sz-tc)/sz,dominant:tc>sz/2?'Tài':tc<sz/2?'Xỉu':'BÌNH'};}
  }); return m;
}
function analyzeEdgeCases(D,t){
  if(D.length<10) return {detected:false};
  const s=D.slice(0,12).map(d=>d.tong),eh=s.filter(x=>x>=14).length,el=s.filter(x=>x<=7).length,w=getPatternWeight(t,'edge_cases');
  if(eh>=5) return {detected:true,prediction:'Xỉu',confidence:Math.round(10*w),name:'Cực Điểm Cao 5+',patternId:'edge_cases'};
  if(el>=5) return {detected:true,prediction:'Tài',confidence:Math.round(10*w),name:'Cực Điểm Thấp 5+',patternId:'edge_cases'};
  return {detected:false};
}
function analyzeDiceTrendLine(D,t){
  if(D.length<3) return {detected:false};
  const c=D[0],p=D[1],cd=[c.xuc_xac_1,c.xuc_xac_2,c.xuc_xac_3],pd=[p.xuc_xac_1,p.xuc_xac_2,p.xuc_xac_3],dir=[];
  for(let i=0;i<3;i++) dir.push(cd[i]>pd[i]?'up':cd[i]<pd[i]?'down':'same');
  const u=dir.filter(d=>d==='up').length,d=dir.filter(d=>d==='down').length,s=dir.filter(d=>d==='same').length;
  const mx=Math.max(...cd),mn=Math.min(...cd),sum=cd.reduce((a,b)=>a+b,0),w=getPatternWeight(t,'dice_trend_line');
  if(cd[0]===cd[1]&&cd[1]===cd[2])
    return {detected:true,prediction:cd[0]>=4?'Xỉu':'Tài',confidence:Math.round(15*w),name:'3 mặt giống',patternId:'dice_trend_line',extra:{face:cd[0],sum}};
  if(u===0&&d===0) return {detected:true,prediction:p.Ket_qua==='Tài'?'Xỉu':'Tài',confidence:Math.round(13*w),name:'Đứng yên hoàn toàn',patternId:'dice_trend_line'};
  if((cd[0]===cd[1])||(cd[1]===cd[2])||(cd[0]===cd[2]))
    return {detected:true,prediction:p.Ket_qua==='Tài'?'Xỉu':'Tài',confidence:Math.round(12*w),name:'2 mặt giống',patternId:'dice_trend_line'};
  if(mx===6&&mn===1) return {detected:true,prediction:p.Ket_qua==='Tài'?'Xỉu':'Tài',confidence:Math.round(13*w),name:'Biên độ cực đại 1‑6',patternId:'dice_trend_line'};
  if(u===1&&d===2) return {detected:true,prediction:'Tài',confidence:Math.round(12*w),name:'1L2X',patternId:'dice_trend_line'};
  if(u===2&&d===1) return {detected:true,prediction:'Xỉu',confidence:Math.round(12*w),name:'2L1X',patternId:'dice_trend_line'};
  if(u===3||d===3) return {detected:true,prediction:p.Ket_qua,confidence:Math.round(11*w),name:'Cùng chiều hoàn toàn',patternId:'dice_trend_line'};
  return {detected:false};
}
function analyzeDayGay(D,t){
  if(D.length<3) return {detected:false};
  const c=D[0],p=D[1],pp=D[2],cd=[c.xuc_xac_1,c.xuc_xac_2,c.xuc_xac_3],pd=[p.xuc_xac_1,p.xuc_xac_2,p.xuc_xac_3],ppd=[pp.xuc_xac_1,pp.xuc_xac_2,pp.xuc_xac_3];
  const dir=[],dir2=[];
  for(let i=0;i<3;i++){dir.push(cd[i]>pd[i]?'up':cd[i]<pd[i]?'down':'same'); dir2.push(pd[i]>ppd[i]?'up':pd[i]<ppd[i]?'down':'same');}
  const u=dir.filter(x=>x==='up').length,d=dir.filter(x=>x==='down').length,s=dir.filter(x=>x==='same').length;
  const w=getPatternWeight(t,'day_gay');
  if(s===2&&u===1) return {detected:true,prediction:'Xỉu',confidence:Math.round(15*w),name:'Dây Gãy 2Đứng‑1Lên',patternId:'day_gay'};
  if(s===2&&d===1) return {detected:true,prediction:'Tài',confidence:Math.round(15*w),name:'Dây Gãy 2Đứng‑1Xuống',patternId:'day_gay'};
  if(u===2&&d===1) return {detected:true,prediction:'Xỉu',confidence:Math.round(14*w),name:'Dây Gãy 2L1X',patternId:'day_gay'};
  if(d===2&&u===1) return {detected:true,prediction:'Tài',confidence:Math.round(14*w),name:'Dây Gãy 2X1L',patternId:'day_gay'};
  return {detected:false};
}
function analyzeBreakPattern(R,D,t){
  if(R.length<5) return {detected:false};
  const w=getPatternWeight(t,'break_pattern'); let ln=1;
  for(let i=1;i<R.length;i++) if(R[i]===R[0])ln++;else break;
  if(ln>=5){
    const df=Math.abs(D[0].tong-D[1].tong),df3=Math.abs(D[0].tong-D[2].tong);
    if(df>=6||df3>=7) return {detected:true,prediction:R[0]==='Tài'?'Xỉu':'Tài',confidence:Math.round(17*w),name:`Gãy cầu biến động ${df}`,patternId:'break_pattern'};
    if(ln>=8) return {detected:true,prediction:R[0]==='Tài'?'Xỉu':'Tài',confidence:Math.round(19*w),name:`Gãy cầu siêu dài ${ln}`,patternId:'break_pattern'};
    if(ln>=6) return {detected:true,prediction:R[0]==='Tài'?'Xỉu':'Tài',confidence:Math.round(15*w),name:`Gãy cầu chuẩn ${ln}`,patternId:'break_pattern'};
  } return {detected:false};
}
function analyzeFibonacciPattern(D,t){
  if(D.length<13) return {detected:false};
  const w=getPatternWeight(t,'fibonacci'),pos=[1,2,3,5,8,13]; let T=0,X=0;
  pos.forEach(p=>{if(p<=D.length) D[p-1].Ket_qua==='Tài'?T++:X++;});
  if(T>=5||X>=5) return {detected:true,prediction:T>X?'Tài':'Xỉu',confidence:Math.round(12*w),name:'Fibonacci',patternId:'fibonacci',ratio:`${T}:${X}`};
  return {detected:false};
}
function analyzeMomentumPattern(D,t){
  if(D.length<12) return {detected:false};
  const l3=D.slice(0,3).map(d=>d.tong).reduce((a,b)=>a+b,0)/3;
  const l6=D.slice(0,6).map(d=>d.tong).reduce((a,b)=>a+b,0)/6;
  const l12=D.slice(0,12).map(d=>d.tong).reduce((a,b)=>a+b,0)/12;
  const mc=l3-l12, w=getPatternWeight(t,'momentum');
  const align=(l3-l6)*(l6-l12);
  if(Math.abs(mc)>=2.2 && align>0)
    return {detected:true,prediction:mc>0?'Xỉu':'Tài',confidence:Math.round(14*w),name:`Momentum mạnh ${mc.toFixed(1)}`,patternId:'momentum'};
  if(Math.abs(mc)>=1.5)
    return {detected:true,prediction:mc>0?'Xỉu':'Tài',confidence:Math.round(11*w),name:`Momentum ${mc>0?'Tăng':'Giảm'}`,patternId:'momentum'};
  return {detected:false};
}
function analyzeResistanceSupport(D,t){
  if(D.length<25) return {detected:false};
  const s=D.slice(0,25).map(d=>d.tong),mx=Math.max(...s),mn=Math.min(...s),md=s[0],w=getPatternWeight(t,'resistance_support');
  const dr=mx-md, ds=md-mn, med=[...s].sort((a,b)=>a-b)[Math.floor(s.length/2)];
  if(dr<=2) return {detected:true,prediction:'Xỉu',confidence:Math.round(12*w),name:`Chạm kháng cự ${mx}`,patternId:'resistance_support'};
  if(ds<=2) return {detected:true,prediction:'Tài',confidence:Math.round(12*w),name:`Chạm hỗ trợ ${mn}`,patternId:'resistance_support'};
  if(Math.abs(md-med)<=1) return {detected:true,prediction:md>10.5?'Xỉu':'Tài',confidence:Math.round(9*w),name:`Quanh trung vị ${med}`,patternId:'resistance_support'};
  return {detected:false};
}
function analyzeWavePattern(D,t){
  if(D.length<14) return {detected:false};
  const R=D.slice(0,14).map(d=>d.Ket_qua),w=getPatternWeight(t,'wave');
  const W=[]; let cw={type:R[0],count:1};
  for(let i=1;i<R.length;i++){if(R[i]===cw.type)cw.count++;else{W.push(cw);cw={type:R[i],count:1};}} W.push(cw);
  if(W.length>=5){
    const L=W.slice(0,5).map(x=>x.count);
    if(L.every((v,i,a)=>i===0||v>=a[i-1])&&L[0]<L[4])
      return {detected:true,prediction:W[0].type==='Tài'?'Xỉu':'Tài',confidence:Math.round(13*w),name:'Sóng Mở Rộng 5',patternId:'wave'};
    if(L.every((v,i,a)=>i===0||v<=a[i-1])&&L[0]>L[4])
      return {detected:true,prediction:W[0].type,confidence:Math.round(12*w),name:'Sóng Thu Hẹp 5',patternId:'wave'};
  }
  if(W.length>=3){
    const avg=W.reduce((a,x)=>a+x.count,0)/W.length;
    if(W[0].count>avg*1.6) return {detected:true,prediction:W[0].type==='Tài'?'Xỉu':'Tài',confidence:Math.round(12*w),name:'Đỉnh sóng cực đại',patternId:'wave'};
  } return {detected:false};
}
function analyzeGoldenRatio(D,t){
  if(D.length<21) return {detected:false};
  const w=getPatternWeight(t,'golden_ratio'),pos=[1,2,3,5,8,13,21]; let T=0,X=0;
  pos.forEach(p=>{if(p<=D.length) D[p-1].Ket_qua==='Tài'?T++:X++;});
  const rt=Math.max(T,X)/Math.min(T,X,1);
  if(rt>=1.58&&rt<=1.72) return {detected:true,prediction:T>X?'Tài':'Xỉu',confidence:Math.round(14*w),name:`Tỷ Lệ Vàng ${rt.toFixed(2)}`,patternId:'golden_ratio'};
  return {detected:false};
}
function analyzeMarkovChain(R,D,t){
  if(R.length<25) return {detected:false};
  const tr={'Tài->Tài':0,'Tài->Xỉu':0,'Xỉu->Tài':0,'Xỉu->Xỉu':0};
  for(let i=0;i<R.length-1;i++) tr[`${R[i+1]}->${R[i]}`]++;
  const TM=learningData[t].transitionMatrix;
  Object.keys(tr).forEach(k=>TM[k]=(TM[k]||0)*0.88+tr[k]*0.12);
  const cr=R[0],w=getPatternWeight(t,'markov_chain');
  let pr,pred;
  if(cr==='Tài'){const s=tr['Tài->Tài']+tr['Tài->Xỉu'];pr=tr['Tài->Tài']/s;pred=pr>0.56?'Tài':'Xỉu';}
  else {const s=tr['Xỉu->Tài']+tr['Xỉu->Xỉu'];pr=tr['Xỉu->Xỉu']/s;pred=pr>0.56?'Xỉu':'Tài';}
  const dev=Math.abs(pr-0.5);
  if(dev>=0.18) return {detected:true,prediction:pred,confidence:Math.round(Math.min(18,dev*55+8)*w),name:`Markov ${(pr*100).toFixed(0)}%`,patternId:'markov_chain'};
  if(dev>=0.1) return {detected:true,prediction:pred,confidence:Math.round(Math.min(14,dev*45+7)*w),name:`Markov nhẹ ${(pr*100).toFixed(0)}%`,patternId:'markov_chain'};
  return {detected:false};
}
function analyzeMovingAverageDrift(D,t){
  if(D.length<25) return {detected:false};
  const s=D.slice(0,25).map(d=>d.tong);
  const ma3=s.slice(0,3).reduce((a,b)=>a+b,0)/3,ma5=s.slice(0,5).reduce((a,b)=>a+b,0)/5;
  const ma10=s.slice(0,10).reduce((a,b)=>a+b,0)/10,ma20=s.slice(0,20).reduce((a,b)=>a+b,0)/20;
  const sd=ma3-ma5,md=ma5-ma10,ld=ma10-ma20,w=getPatternWeight(t,'moving_avg_drift');
  const sign=[sd,md,ld].every(v=>v>0)||[sd,md,ld].every(v=>v<0);
  if(sign&&Math.abs(sd)>1.2&&Math.abs(md)>0.8)
    return {detected:true,prediction:sd>0?'Tài':'Xỉu',confidence:Math.round(15*w),name:'MA CÙNG CHIỀU MẠNH',patternId:'moving_avg_drift'};
  if(Math.abs(sd)>2)
    return {detected:true,prediction:sd>0?'Xỉu':'Tài',confidence:Math.round(13*w),name:'MA Đảo Chiều Nhanh',patternId:'moving_avg_drift'};
  return {detected:false};
}
function analyzeSumPressure(D,t){
  const MU=10.5;
  if(D.length<15) return {detected:false};
  const s=D.slice(0,20).map(d=>d.tong),avg=s.reduce((a,b)=>a+b,0)/s.length,dev=avg-MU;
  const eh=s.filter(x=>x>=14).length,el=s.filter(x=>x<=7).length,nc=s.filter(x=>x>=9&&x<=12).length;
  const sd=Math.sqrt(s.reduce((a,v)=>a+Math.pow(v-avg,2),0)/s.length),w=getPatternWeight(t,'sum_pressure');
  if(Math.abs(dev)>=2) return {detected:true,prediction:dev>0?'Xỉu':'Tài',confidence:Math.round(Math.min(17,Math.abs(dev)*5.5+7)*w),name:`Áp lực cực ${dev.toFixed(2)}`,patternId:'sum_pressure'};
  if(Math.abs(dev)>=1.3) return {detected:true,prediction:dev>0?'Xỉu':'Tài',confidence:Math.round(Math.min(14,Math.abs(dev)*4.5+7)*w),name:`Áp lực TB ${dev.toFixed(2)}`,patternId:'sum_pressure'};
  if(eh>=5) return {detected:true,prediction:'Xỉu',confidence:Math.round(14*w),name:'Áp lực cực cao 5+',patternId:'sum_pressure'};
  if(el>=5) return {detected:true,prediction:'Tài',confidence:Math.round(14*w),name:'Áp lực cực thấp 5+',patternId:'sum_pressure'};
  if(sd<1.8&&nc>=12) return {detected:true,prediction:s[0]>MU?'Xỉu':'Tài',confidence:Math.round(11*w),name:'Vùng siêu ổn định',patternId:'sum_pressure'};
  return {detected:false};
}
function analyzeVolatility(D,t){
  if(D.length<12) return {detected:false};
  const s=D.slice(0,12).map(d=>d.tong),ch=[];
  for(let i=0;i<s.length-1;i++) ch.push(Math.abs(s[i]-s[i+1]));
  const avg=ch.reduce((a,b)=>a+b,0)/ch.length,mx=Math.max(...ch),rc=ch[0],w=getPatternWeight(t,'volatility');
  if(avg>4.5&&mx>=7) return {detected:true,prediction:D[0].Ket_qua==='Tài'?'Xỉu':'Tài',confidence:Math.round(13*w),name:'Biến động rất cao',patternId:'volatility'};
  if(avg>3.5) return {detected:true,prediction:D[0].Ket_qua==='Tài'?'Xỉu':'Tài',confidence:Math.round(11*w),name:'Biến động cao',patternId:'volatility'};
  if(avg<1.8&&rc>=5) return {detected:true,prediction:D[0].Ket_qua,confidence:Math.round(12*w),name:'Đột biến chuẩn bị',patternId:'volatility'};
  return {detected:false};
}
function analyzeSunHotCold(R,D,t){
  if(R.length<10) return {detected:false};
  const l10=R.slice(0,10),tc=l10.filter(r=>r==='Tài').length,xc=10-tc,w=getPatternWeight(t,'sun_hot_cold');
  const boost=Math.max(tc,xc)/10;
  if(tc>=8) return {detected:true,prediction:'Xỉu',confidence:Math.round(15*w*boost),name:`Nóng Tài ${tc}/10 → hồi`,patternId:'sun_hot_cold'};
  if(xc>=8) return {detected:true,prediction:'Tài',confidence:Math.round(15*w*boost),name:`Nóng Xỉu ${xc}/10 → hồi`,patternId:'sun_hot_cold'};
  if(tc>=7) return {detected:true,prediction:'Tài',confidence:Math.round(13*w*boost),name:`Nóng Tài ${tc}/10`,patternId:'sun_hot_cold'};
  if(xc>=7) return {detected:true,prediction:'Xỉu',confidence:Math.round(13*w*boost),name:`Nóng Xỉu ${xc}/10`,patternId:'sun_hot_cold'};
  return {detected:false};
}
function analyzeSunStreakBreak(R,D,t){
  if(R.length<5) return {detected:false};
  let ln=1,ct=R[0]; for(let i=1;i<R.length;i++) if(R[i]===ct)ln++;else break;
  const w=getPatternWeight(t,'sun_streak_break')*Math.pow(1.08,ln-4);
  const sums=D.slice(0,Math.min(ln,10)).map(d=>d.tong||0).filter(x=>x>0);
  const avg=sums.length>0?sums.reduce((a,b)=>a+b,0)/sums.length:10.5;
  const br=ln>=6||(ln>=5&&((avg<=9&&ct==='Tài')||(avg>=12&&ct==='Xỉu')));
  return {detected:true,streakLength:ln,
    prediction:br?(ct==='Tài'?'Xỉu':'Tài'):ct,
    confidence:Math.round((br?Math.min(19,9+ln*1.8):Math.min(15,6+ln*1.7))*w),
    name:`Đứt chuỗi ${ln} ${ct}`,patternId:'sun_streak_break'};
}
function analyzeSunBalance(R,t){
  if(R.length<15) return {detected:false};
  const l15=R.slice(0,15),tc=l15.filter(r=>r==='Tài').length,xc=15-tc,df=Math.abs(tc-xc),w=getPatternWeight(t,'sun_balance');
  if(df>=9) return {detected:true,prediction:tc<xc?'Tài':'Xỉu',confidence:Math.round(Math.min(15,df+5)*w),name:`Mất cân bằng cực ${tc}T‑${xc}X`,patternId:'sun_balance'};
  if(df>=7) return {detected:true,prediction:tc<xc?'Tài':'Xỉu',confidence:Math.round(Math.min(13,df+4)*w),name:`Mất cân bằng ${tc}T‑${xc}X`,patternId:'sun_balance'};
  if(df<=1){const l3=R.slice(0,3); return {detected:true,prediction:l3.filter(r=>r==='Tài').length>=2?'Xỉu':'Tài',confidence:Math.round(9*w),name:'Cân bằng hoàn hảo',patternId:'sun_balance'};}
  return {detected:false};
}
function analyzeSunMomentumShift(R,D,t){
  if(R.length<12) return {detected:false};
  const a=R.slice(0,6),b=R.slice(6,12),ta=a.filter(r=>r==='Tài').length,tb=b.filter(r=>r==='Tài').length,sh=ta-tb,w=getPatternWeight(t,'sun_momentum_shift');
  if(Math.abs(sh)>=5) return {detected:true,prediction:sh>0?'Tài':'Xỉu',confidence:Math.round(15*w),name:`Đổi chiều mạnh ${sh}`,patternId:'sun_momentum_shift'};
  if(Math.abs(sh)>=4) return {detected:true,prediction:sh>0?'Tài':'Xỉu',confidence:Math.round(13*w),name:`Đổi chiều ${sh}`,patternId:'sun_momentum_shift'};
  return {detected:false};
}

/* ============================================================
   ⚡️ NÂNG CẤP HÀM TỔNG HỢP - TÍNH ĐIỂM ĐỘNG THEO NÓNG ĐỘ & ĐỒNG THUẬN
   🔒 GIỮ NGUYÊN HOÀN TOÀN THAM SỐ, CÁCH GỌI, CHỈ SỬA CÔNG THỨC BÊN TRONG
   ============================================================ */
function calculateAdvancedPrediction(D,t){
  const L50=D.slice(0,50), R=L50.map(d=>d.Ket_qua);
  initializePatternStats(t);
  const P=[],F=[],A=[];
  const rn=r=>{if(r.detected){P.push({prediction:r.prediction,confidence:r.confidence,priority:r.priority||5,name:r.name,pid:r.patternId,hot:learningData[t].patternStats[r.patternId]?.hot||0.5});F.push(r.name);A.push(r);}};
  rn({...analyzeCauRong(R,t),priority:15});
  rn({...analyzeBreakPattern(R,L50,t),priority:14});
  rn({...analyzeSunStreakBreak(R,L50,t),priority:14});
  rn({...analyzeDayGay(L50,t),priority:13});
  rn({...analyzeSunHotCold(R,L50,t),priority:13});
  rn({...analyzeSunMomentumShift(R,L50,t),priority:13});
  rn({...analyzeMarkovChain(R,L50,t),priority:12});
  rn({...analyzeSunBalance(R,t),priority:12});
  rn({...analyzeDiceTrendLine(L50,t),priority:11});
  rn({...analyzeMovingAverageDrift(L50,t),priority:11});
  rn({...analyzeSumPressure(L50,t),priority:11});
  rn({...analyzeCauBet(R,t),priority:10});
  rn({...analyzeResistanceSupport(L50,t),priority:10});
  rn({...analyzeVolatility(L50,t),priority:10});
  rn({...analyzeCauDao11(R,t),priority:9});
  rn({...analyzeCau44(R,t),priority:9});
  rn({...analyzeCau55(R,t),priority:9});
  rn({...analyzeSmartBet(R,t),priority:9});
  rn({...analyzeMomentumPattern(L50,t),priority:9});
  rn({...analyzeGoldenRatio(L50,t),priority:9});
  rn({...analyzeCau22(R,t),priority:8});
  rn({...analyzeCau33(R,t),priority:8});
  rn({...analyzeCauBeCau(R,t),priority:8});
  rn({...analyzeCauZiczac(R,t),priority:8});
  rn({...analyzeCau121(R,t),priority:7});
  rn({...analyzeCau123(R,t),priority:7});
  rn({...analyzeCau321(R,t),priority:7});
  rn({...analyzeCau212(R,t),priority:7});
  rn({...analyzeCau1221(R,t),priority:7});
  rn({...analyzeCau2112(R,t),priority:7});
  rn({...analyzeCauGap(R,t),priority:7});
  rn({...detectCyclePattern(R,t),priority:7});
  rn({...analyzeCauNhipNghieng(R,t),priority:7});
  rn({...analyzeWavePattern(L50,t),priority:8});
  rn({...analyzeCau3Van1(R,t),priority:6});
  rn({...analyzeCauNhayCoc(R,t),priority:6});
  rn({...analyzeCauDoi(R,t),priority:8});
  rn({...analyzeEdgeCases(L50,t),priority:5});
  rn({...analyzeFibonacciPattern(L50,t),priority:8});
  const dist=analyzeDistribution(L50,t);
  if(dist.imbalance>0.22) rn({prediction:dist.taiPercent<50?'Tài':'Xỉu',confidence:Math.round(7*getPatternWeight(t,'distribution')),priority:4,name:'Phân bố lệch mạnh',detected:true,patternId:'distribution'});
  const dp=analyzeDicePatterns(L50);
  if(dp.extreme!=='BÌNH THƯỜNG') rn({prediction:dp.extreme==='CAO'?'Xỉu':'Tài',confidence:Math.round(8*getPatternWeight(t,'dice_pattern')),priority:5,name:`Xúc xắc ${dp.extreme} Z=${dp.zScore.toFixed(2)}`,detected:true,patternId:'dice_pattern'});
  const st=analyzeSumTrend(L50);
  if(st.strength>0.45&&st.alignment==='CÙNG CHIỀU') rn({prediction:st.trend==='increasing'?'Tài':'Xỉu',confidence:Math.round(6*getPatternWeight(t,'sum_trend')),priority:3,name:`Xu hướng tổng ${st.alignment}`,detected:true,patternId:'sum_trend'});
  if(P.length===0) rn({...analyzeCauTuNhien(R,t),priority:1});

  P.sort((a,b)=>b.priority-a.priority||b.confidence-a.confidence);
  const T=P.filter(p=>p.prediction==='Tài'), X=P.filter(p=>p.prediction==='Xỉu');
  // ⭐ TÍNH ĐIỂM MỚI: priority × confidence × (1+hot)
  const TS=T.reduce((s,p)=>s+p.confidence*p.priority*(1+p.hot),0);
  const XS=X.reduce((s,p)=>s+p.confidence*p.priority*(1+p.hot),0);
  let fin=TS>=XS?'Tài':'Xỉu';
  fin=getSmartPredictionAdjustment(t,fin,A);

  let base=50;
  P.slice(0,4).forEach(p=>{if(p.prediction===fin) base+=p.confidence*(1+p.hot*0.4);});
  const agree=Math.max(T.length,X.length)/Math.max(P.length,1);
  base += agree>=0.75 ? 6 : agree>=0.6 ? 3 : agree<=0.4 ? -4 : 0;
  base += Math.round(agree*10);
  base += getAdaptiveConfidenceBoost(t);
  let conf=Math.max(52,Math.min(90,Math.round(base)));
  const rev=applyAutoReversal(t,fin);
  return {prediction:rev.prediction,confidence:conf,factors:F,allPatterns:A,reversed:rev.reversed,originalPrediction:rev.originalPrediction,
    score:{T:TS.toFixed(1),X:XS.toFixed(1)},counts:{T:T.length,X:X.length,total:P.length},diceInfo:dp,sumInfo:st};
}

/* ============================================================
   🔒 PHẦN KẾT NỐI + CLASS TX_LogicPen_V4 + API + COLLECTOR
   ⭐ GIỮ NGUYÊN 100% TOÀN BỘ NHƯ BAN ĐẦU, KHÔNG XÓA DÒNG NÀO
   ============================================================ */
function toTaiXiu(s){return s.toUpperCase()==='TAI'?'Tài':'Xỉu';}
function toTAIXIU(s){return (s||'').toUpperCase().includes('TÀI')||s.toUpperCase()==='TAI'?'TAI':'XIU';}
function mapDataForAlgo(h){return h.slice().reverse().map(x=>({Ket_qua:toTaiXiu(x.ket_qua),tong:x.tong,xuc_xac_1:x.xuc_xac_1,xuc_xac_2:x.xuc_xac_2,xuc_xac_3:x.xuc_xac_3}));}
function runBothPredictions(h){
  const v4=new TX_LogicPen_V4(); v4.loadData(h); const r1=v4.predict(h);
  const AD=mapDataForAlgo(h), r2=AD.length>=3?calculateAdvancedPrediction(AD,'b52'):null;
  const p1=r1.pred,c1=r1.conf, p2=r2?toTAIXIU(r2.prediction):p1, c2=r2?r2.confidence:c1;
  let fp,fc,ft,fr;
  if(p1===p2){fp=p1;fc=Math.min(93,Math.round((c1+c2)/2+4));ft=`CÙNG CHIỀU | V4:${r1.type} | NÂNG CAO:${r2?.allPatterns?.[0]?.name||'đa mẫu'}`;fr=`✅ 2 thuật toán cùng ${fp} | ${r1.reason} | ${r2?.factors?.slice(0,4)?.join(', ')||''}`;}
  else{const b=c2>=c1?{p:p2,c:c2,s:'NÂNG CAO',i:r2}:{p:p1,c:c1,s:'V4',i:r1};fp=b.p;fc=b.c;ft=`TRÁI CHIỀU → ${b.s}`;fr=`⚖️ V4:${p1}(${c1}%) NÂNG CAO:${p2}(${c2}%) → chọn ${fp}`;}
  return {v4:r1,advanced:r2,final:{pred:fp,conf:fc,type:ft,reason:fr}};
}

let stats={total:0,correct:0,wrong:0,last_prediction:null,last_prediction_full:null,last_prediction_advanced:null,start_time:vnNow(),history:[],total_predictions_made:0,prediction_started:false};
class TX_LogicPen_V4{
  constructor(){this.error_streak=0;this.last_prediction=null;this.history=[];}
  loadData(d){this.history=[...d].sort((a,b)=>(b.phien||0)-(a.phien||0));}
  _arr(){return this.history.map(s=>(s.ket_qua||'').toUpperCase().replace('XỈU','XIU').replace('TÀI','TAI'));}
  _points(){return this.history.filter(s=>s.tong!=null).map(s=>s.tong);}
  cauSap(a){if(a.length<2)return null;let l=1;for(let i=1;i<a.length;i++)if(a[i]===a[0])l++;else break;if(l>=2&&l<=5)return{pred:a[0],conf:72,type:'Đu Bệt',reason:`Bệt ${l}`};if(l>=6)return{pred:a[0]==='TAI'?'XIU':'TAI',conf:82,type:'Bẻ Bệt Rồng',reason:`Bệt dài ${l}`};return null;}
  cauNoi(a){if(a.length<5)return null;for(let i=0;i<4;i++)if(a[i]===a[i+1])return null;return{pred:a[0]==='TAI'?'XIU':'TAI',conf:84,type:'Cầu Nối 1‑1',reason:'Nhịp 1‑1 ổn định'};}
  cauDoi(a){if(a.length<4)return null;if(a[0]===a[1]&&a[2]===a[3]&&a[0]!==a[2])return{pred:a[2],conf:80,type:'Cầu 2‑2',reason:'AABB→B'};if(a.length>=6&&a[0]===a[1]&&a[1]===a[2]&&a[3]===a[4]&&a[4]===a[5]&&a[0]!==a[3])return{pred:a[3],conf:82,type:'Cầu 3‑3',reason:'AAABBB→B'};return null;}
  cauGay(a){if(a.length>=5&&a[0]===a[1]&&a[1]===a[2]&&a[2]!==a[3]&&a[3]===a[4])return{pred:a[3],conf:76,type:'Gãy 3‑2',reason:'AAABB→B'};if(a.length>=5&&a[0]===a[1]&&a[1]!==a[2]&&a[2]===a[3]&&a[3]===a[4])return{pred:a[2],conf:76,type:'Gãy 2‑3',reason:'AABBB→B'};if(a.length>=4&&a[0]!==a[1]&&a[1]===a[2]&&a[2]!==a[3]&&a[0]===a[3])return{pred:a[1],conf:74,type:'Gãy 1‑2‑1',reason:'ABBA→B'};return null;}
  phatHienMauLap(a){if(a.length<6)return null;for(let L=2;L<=4;L++){const p=a.slice(0,L);for(let i=L;i<a.length-L;i++){if(JSON.stringify(a.slice(i,i+L))===JSON.stringify(p)&&a[i-1])return{pred:a[i-1],conf:90,type:'Mẫu Lặp',reason:`Mẫu ${p.join(',')}`};}}return null;}
  duDoanVi(){const p=this._points();if(p.length<5)return null;const ls=p[0],pr=p[1],a5=p.slice(0,5).reduce((x,y)=>x+y,0)/5;if(ls>=15)return{pred:'XIU',conf:78,type:'Cực đại',reason:`${ls}→Xỉu`};if(ls<=5)return{pred:'TAI',conf:78,type:'Cực tiểu',reason:`${ls}→Tài`};if(a5>11.2&&ls>pr)return{pred:'XIU',conf:70,type:'Bão hòa',reason:'Đà tăng đỉnh'};if(a5<9.8&&ls<pr)return{pred:'TAI',conf:70,type:'Cạn kiệt',reason:'Đà giảm đáy'};return null;}
  tongHopDuDoan(){const a=this._arr();if(a.length<2)return null;return this.phatHienMauLap(a)||this.cauNoi(a)||this.cauDoi(a)||this.cauGay(a)||this.cauSap(a)||this.duDoanVi()||{pred:a[0],conf:55,type:'Theo',reason:'Bám cuối'};}
  apDungDaoChieu(p){if(!p||this.history.length<1)return p;const c=this._arr()[0];if(this.error_streak>=2&&this.last_prediction&&this.last_prediction!==c)return{...p,pred:p.pred==='TAI'?'XIU':'TAI',conf:Math.min(89,p.conf+10),reason:`🔄 Đảo:${p.reason}`};return p;}
  predict(d){this.loadData(d);let r=this.tongHopDuDoan();r=r?this.apDungDaoChieu(r):{pred:this._arr()[0]||'TAI',conf:50,type:'Theo',reason:'Thiếu dữ liệu'};this.last_prediction=r.pred;return r;}
  updateStatus(a){if(this.last_prediction){const x=a.toUpperCase().replace('XỈU','XIU').replace('TÀI','TAI');this.last_prediction===x?this.error_streak=0:this.error_streak++;}}
}
const predictor=new TX_LogicPen_V4();
function loadHistory(){try{if(fs.existsSync(DATA_FILE))return JSON.parse(fs.readFileSync(DATA_FILE)).history||[];}catch(e){}return [];}
function saveHistory(h){const d=path.dirname(DATA_FILE);if(!fs.existsSync(d))fs.mkdirSync(d,{recursive:true});const x=h.slice(-MAX_STORAGE);fs.writeFileSync(DATA_FILE,JSON.stringify({history:x,total_sessions:x.length,max_storage:MAX_STORAGE,last_updated:vnNow()},null,2));}
function saveStatsFile(){const d=path.dirname(STATS_FILE);if(!fs.existsSync(d))fs.mkdirSync(d,{recursive:true});fs.writeFileSync(STATS_FILE,JSON.stringify({...stats,total_predictions_made:stats.total_predictions_made,max_predictions:MAX_PREDICTIONS,min_data_required:MIN_DATA_FOR_PREDICTION,last_updated:vnNow()},null,2));}
function autoVerify(h){
  if(stats.last_prediction&&h.length){
    const lp=stats.last_prediction,lt=h[h.length-1];
    if(lt.phien===lp.phien&&lt.ket_qua){
      stats.total++;
      const a=lt.ket_qua.toUpperCase().replace('XỈU','XIU').replace('TÀI','TAI'),ok=lp.prediction.toUpperCase()===a;
      ok?stats.correct++:stats.wrong++;
      predictor.updateStatus(lt.ket_qua);
      if(stats.last_prediction_advanced){
        const ar=stats.last_prediction_advanced,ak=toTaiXiu(a);
        ar.allPatterns?.forEach(q=>q.patternId&&updatePatternPerformance('b52',q.patternId,q.prediction===ak));
        const sk=learningData.b52.streakAnalysis;
        ok?(sk.wins++,sk.currentStreak=Math.max(1,sk.currentStreak+1),sk.bestStreak=Math.max(sk.bestStreak,sk.currentStreak))
          :(sk.losses++,sk.currentStreak=Math.min(-1,sk.currentStreak-1),sk.worstStreak=Math.min(sk.worstStreak,sk.currentStreak));
        learningData.b52.recentAccuracy.push(ok?1:0);if(learningData.b52.recentAccuracy.length>20)learningData.b52.recentAccuracy.shift();
        updateReversalState('b52',ok);
      }
      stats.history.push({phien:lt.phien,prediction:lp.prediction,actual:lt.ket_qua,confidence:lp.confidence,correct:ok,timestamp:vnNow()});
      if(stats.history.length>500)stats.history=stats.history.slice(-500);
      console.log(`🔍 #${lt.phien} ${ok?'✅ĐÚNG':'❌SAI'} → ${((stats.correct/Math.max(stats.total,1))*100).toFixed(1)}%`);
      stats.last_prediction=null; saveStatsFile();
    }
  }
}
function autoPredict(h){
  if(!stats.prediction_started){if(h.length>=MIN_DATA_FOR_PREDICTION){stats.prediction_started=true;console.log('✅ BẮT ĐẦU DỰ ĐOÁN');}else return;}
  if(stats.total_predictions_made>=MAX_PREDICTIONS)return;
  if(h.length>=5){
    try{
      const b=runBothPredictions(h),r=b.final,cur=h[h.length-1];
      const ph=typeof cur.phien==='string'?parseInt(cur.phien.replace('#',''))||0:cur.phien||0,np=ph+1;
      stats.last_prediction={phien:np,prediction:r.pred,confidence:r.conf};
      stats.last_prediction_advanced=b.advanced;
      stats.last_prediction_full={phien:np,du_doan:r.pred,do_tin_cay:r.conf+'%',loai_cau:r.type,ly_do:r.reason,
        logic_v4:{du_doan:b.v4.pred,do_tin_cay:b.v4.conf+'%',loai_cau:b.v4.type,ly_do:b.v4.reason},
        thuat_toan_nang_cao:b.advanced?{du_doan:toTAIXIU(b.advanced.prediction),do_tin_cay:b.advanced.confidence+'%',dao_chieu:b.advanced.reversed,diem:b.advanced.score,mau:b.advanced.factors?.slice(0,8)||[],xuc_xac:b.advanced.diceInfo,xu_huong_tong:b.advanced.sumInfo}:'Chưa đủ',
        error_streak:predictor.error_streak,thoi_gian:vnNow()};
      stats.total_predictions_made++;
      console.log(`🎯 #${np}: ${r.pred} ${r.conf}% | ${r.type}`);
      saveStatsFile();
    }catch(e){console.error('Lỗi dự đoán:',e.message);}
  }
}
function safeInt(v,d=0){const x=parseInt(v);return isNaN(x)?d:x;}
let currentHistoryRef=[];
const predictionServer=http.createServer((q,r)=>{
  r.setHeader('Content-Type','application/json; charset=utf-8');
  r.setHeader('Access-Control-Allow-Origin','*');
  if(q.method==='GET'&&q.url==='/sun'){
    r.writeHead(200);r.end(JSON.stringify({
      trang_thai:'hoat_dong',thoi_gian:vnNow(),
      du_lieu:currentHistoryRef.length,toi_thieu:MIN_DATA_FOR_PREDICTION,
      san_sang:stats.prediction_started,tong_du_doan:stats.total_predictions_made,
      tong_kt:stats.total,dung:stats.correct,sai:stats.wrong,
      ty_le_dung:stats.total?((stats.correct/stats.total)*100).toFixed(2)+'%':'Chưa có',
      du_doan_tiep:stats.last_prediction_full||'Chờ đủ dữ liệu',
      cuoi:currentHistoryRef.length?currentHistoryRef[currentHistoryRef.length-1]:null,
      sai_lien_tiep:predictor.error_streak
    },null,2));return;
  }
  r.writeHead(404);r.end(JSON.stringify({loi:'Gọi /sun'}));
});
predictionServer.listen(API_PORT,()=>console.log('🌐 API: http://localhost:'+API_PORT+'/sun'));
async function collect(){
  console.log('🚀 KHỞI ĐỘNG');
  let h=loadHistory(); currentHistoryRef=h;
  console.log('📚 Đã tải',h.length,'phiên');
  try{if(fs.existsSync(STATS_FILE))stats={...stats,...JSON.parse(fs.readFileSync(STATS_FILE))};}catch(e){}
  while(1){
    try{
      const res=await axios.get(API_URL,{timeout:15000});
      if(res.status===200&&res.data.data?.length){
        const ex=new Set(h.map(x=>x.phien)),nw=[];
        for(const it of res.data.data){
          const ph=safeInt(it.Phien);if(ph<=0||ex.has(ph))continue;
          h.push({phien:ph,ket_qua:String(it.Ket_qua||''),tong:safeInt(it.Tong),xuc_xac_1:safeInt(it.Xuc_xac_1),xuc_xac_2:safeInt(it.Xuc_xac_2),xuc_xac_3:safeInt(it.Xuc_xac_3)});
          ex.add(ph);nw.push(1);
        }
        if(nw.length){
          h=h.slice(-MAX_STORAGE).sort((a,b)=>a.phien-b.phien);currentHistoryRef=h;saveHistory(h);
          const l=h[h.length-1];console.log(`🎲 #${l.phien} ${l.ket_qua} [${l.xuc_xac_1},${l.xuc_xac_2},${l.xuc_xac_3}]=${l.tong}`);
          autoVerify(h);autoPredict(h);
        }
      }
    }catch(e){console.error('❌',e.message);}
    await new Promise(x=>setTimeout(x,3000));
  }
}
process.on('SIGINT',()=>{saveStatsFile();predictionServer.close();process.exit();});
collect().catch(console.error);