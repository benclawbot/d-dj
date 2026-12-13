# Optional catalog regression: Python with numpy, scipy, plus FFmpeg.
import numpy as np,json,subprocess
from scipy import signal, ndimage
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
P=Path(__file__).resolve().parent.parent/'dist'
new=json.loads((P/'playlist.json').read_text())
assert all(0 <= t['confidence'] < .13 for t in new if t['gridStatus']=='tempo-only'), 'Uncertain grids must not claim beat lock'
fs=11025; hop=22
def check(t):
 x=np.frombuffer(subprocess.check_output(['ffmpeg','-v','error','-i',str(P/t['url']),'-ar',str(fs),'-ac','1','-f','f32le','-']),np.float32)
 y=signal.sosfiltfilt(signal.butter(3,[43,110],fs=fs,btype='bandpass',output='sos'),x)
 e=ndimage.gaussian_filter1d(np.sqrt(np.mean(y[:len(y)//hop*hop].reshape(-1,hop)**2,axis=1)),2)
 w=np.maximum(e-np.r_[np.zeros(9),e[:-9]],0)*np.sqrt(e+1e-5)
 idx=signal.find_peaks(w, distance=85,prominence=max(1e-5,np.quantile(w,.93)*.40))[0]
 s=idx*hop/fs
 def errs(row):
  ret=[]
  for start in np.arange(9,t['duration']-10,19.4):
   m=(s>start)&(s<start+10.2)
   if sum(m)<6:continue
   p=60/row['bpm']; z=np.sum(w[idx[m]]*np.exp(2j*np.pi*s[m]/p))/(np.sum(w[idx[m]])+1e-10)
   if abs(z)<.18:continue
   phase=np.angle(z)/(2*np.pi)*p-.011
   ret.append(abs((phase-row['offset']+p/2)%p-p/2)*1000)
  return ret
 return t['id'],errs(t)
with ThreadPoolExecutor(5) as f:
 results=list(f.map(check,[t for t in new if t['gridStatus']=='kick-checked']))
errors=[value for _,values in results for value in values]
for name,values in results:
 assert len(values)>=3 and np.median(values)<32, (name,values)
print(f'{len(results)} kick-checked tracks, {len(errors)} excerpts, median {np.median(errors):.1f} ms, p90 {np.percentile(errors,90):.1f} ms')
assert len(errors)>=120 and np.median(errors)<12 and np.percentile(errors,90)<38
