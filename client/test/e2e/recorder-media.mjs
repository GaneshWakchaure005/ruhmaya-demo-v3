// Runs in Chromium. Only the two input-device methods are replaced.
export function installSyntheticMedia() {
  const fixture = window.captureFixture = { tracks: [], recorders: [], audioContexts: [], displayGrants: 0, micGrants: 0 };
  const NativeAudioContext = window.AudioContext;
  window.AudioContext = class extends NativeAudioContext {
    constructor(options) {
      super(options);
      fixture.audioContexts.push(this);
    }
  };
  let context;
  function tone(frequency) {
    context ??= new NativeAudioContext();
    void context.resume();
    const oscillator = new OscillatorNode(context, { frequency });
    const destination = context.createMediaStreamDestination();
    oscillator.connect(new GainNode(context, { gain: 0.15 })).connect(destination);
    oscillator.start();
    return destination.stream.getAudioTracks()[0];
  }
  navigator.mediaDevices.getDisplayMedia = async options => {
    fixture.displayGrants++;
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.min(1920, options.video.width.max), height: Math.min(1080, options.video.height.max) });
    const drawing = canvas.getContext('2d');
    // The standard scene has local motion inside a mostly stable call layout.
    // The stress variant redraws the full tab, including abrupt scene cuts.
    const stress = sessionStorage.getItem('stress-video') === '1';
    let frame = 0;
    function paint() {
      drawing.fillStyle = '#343947';
      drawing.fillRect(0, 0, canvas.width, canvas.height);
      drawing.fillStyle = performance.now() % 400 < 200 ? 'red' : 'blue';
      drawing.fillRect(0, 0, stress ? canvas.width : 256, stress ? canvas.height : 180);
      // A moving textured region exercises rate control on high-detail content.
      frame++;
      for (let n = 0; n < (stress ? 240 : 65); n++) {
        const value = (n * 113 + frame * 71) % 255;
        drawing.fillStyle = 'rgb(' + [value, 255 - value, value].join(',') + ')';
        drawing.fillRect((n * 233 + frame * 7) % 1024, (n * 129 + frame * 11) % 650, 32, 32);
      }
    }
    paint();
    setInterval(paint, 1000 / options.video.frameRate.max);
    const video = canvas.captureStream(options.video.frameRate.max).getVideoTracks()[0];
    const nativeSettings = video.getSettings.bind(video);
    video.getSettings = () => ({ ...nativeSettings(), displaySurface: 'browser' });
    const sources = [video, tone(440)];
    fixture.tracks.push(...sources);
    return new MediaStream(sources);
  };
  navigator.mediaDevices.getUserMedia = async () => {
    fixture.micGrants++;
    const mic = tone(880);
    fixture.tracks.push(mic);
    return new MediaStream([mic]);
  };
  window.MediaRecorder = class extends MediaRecorder {
    constructor(stream, options) {
      super(stream, options);
      fixture.recorders.push(this);
    }
  };
}

// Decode the actual downloaded bytes, check for both input frequencies and sample
// successive decoded frames to distinguish the fixture video from a black frame.
export async function inspectDownload(base64) {
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  const audio = new AudioContext();
  const video = document.createElement('video');
  video.muted = true;
  const url = URL.createObjectURL(new Blob([bytes], { type: bytes[0] === 0x1a ? 'video/webm' : 'video/mp4' }));
  try {
    const decoded = await audio.decodeAudioData(bytes.buffer.slice(0));
    const samples = decoded.getChannelData(0);
    const count = Math.floor(decoded.sampleRate * 0.25);
    function amplitude(hz) {
      let real = 0, imaginary = 0;
      for (let i = 0; i < count; i++) {
        const angle = 2 * Math.PI * hz * i / decoded.sampleRate;
        real += samples[count + i] * Math.cos(angle);
        imaginary += samples[count + i] * Math.sin(angle);
      }
      return 2 * Math.hypot(real, imaginary) / count;
    }
    const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
    const drawing = canvas.getContext('2d', { willReadFrequently: true });
    const colors = new Set();
    video.src = url;
    await video.play();
    const deadline = performance.now() + 4000;
    while (!video.ended && colors.size < 2 && performance.now() < deadline) {
      drawing.drawImage(video, 0, 0, 160, 120, 0, 0, 1, 1);
      const [red, , blue] = drawing.getImageData(0, 0, 1, 1).data;
      if (red > blue + 100) colors.add('red');
      if (blue > red + 100) colors.add('blue');
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    return { width: video.videoWidth, height: video.videoHeight, colors: [...colors].sort(),
      duration: decoded.duration, tab: amplitude(440), mic: amplitude(880), noise: amplitude(660) };
  } finally {
    video.pause();
    URL.revokeObjectURL(url);
    await audio.close();
  }
}
