(function () {
  if (window.__mkCallBoosterInstalled) return;
  window.__mkCallBoosterInstalled = true;

  var state = {
    micBoostPct: 250,
    audioBoostPct: 200,
    speakerBoostPct: 100,
    bassDb: 6,
    micMuted: false,
    monitorAudio: true
  };

  var ctx = null;
  var audioBus = null;
  var monitorGain = null;
  var activeSessions = [];
  var currentSource = null;

  function ensureCtx() {
    if (!ctx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      audioBus = ctx.createGain();
      audioBus.gain.value = state.audioBoostPct / 100;

      monitorGain = ctx.createGain();
      monitorGain.gain.value = state.monitorAudio ? 0.85 : 0;
      audioBus.connect(monitorGain);
      monitorGain.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(function () {});
    }
    return ctx;
  }

  function syncSessionParams(s) {
    try {
      var now = ctx ? ctx.currentTime : 0;
      var targetMic = state.micMuted ? 0 : Math.max(0, Math.min(6, state.micBoostPct / 100));
      s.micGain.gain.setTargetAtTime(targetMic, now, 0.02);
      s.bass.gain.setTargetAtTime(Math.max(-12, Math.min(18, state.bassDb)), now, 0.02);
    } catch (e) {}
  }

  function syncAllParams() {
    if (audioBus && ctx) {
      try {
        audioBus.gain.setTargetAtTime(Math.max(0, Math.min(6, state.audioBoostPct / 100)), ctx.currentTime, 0.02);
      } catch (e) {}
    }
    if (monitorGain && ctx) {
      try {
        monitorGain.gain.setTargetAtTime(state.monitorAudio ? 0.85 : 0, ctx.currentTime, 0.02);
      } catch (e) {}
    }
    activeSessions = activeSessions.filter(function (s) { return s && !s.closed; });
    activeSessions.forEach(syncSessionParams);
  }

  function hookSpeakerElement(el) {
    if (!el || el.__mkHooked) return;
    if (state.speakerBoostPct === 100) return;
    var ac = ensureCtx();
    if (!ac) return;
    try {
      var src = null;
      if (el.srcObject && typeof MediaStream !== 'undefined' && el.srcObject instanceof MediaStream) {
        if (el.srcObject.getAudioTracks().length === 0) return;
        src = ac.createMediaStreamSource(el.srcObject);
        el.muted = true;
      } else {
        src = ac.createMediaElementSource(el);
      }
      var gain = ac.createGain();
      var comp = ac.createDynamicsCompressor();
      comp.threshold.value = -3;
      comp.knee.value = 12;
      comp.ratio.value = 12;
      gain.gain.value = Math.max(0, Math.min(6, state.speakerBoostPct / 100));
      src.connect(gain);
      gain.connect(comp);
      comp.connect(ac.destination);
      el.__mkHooked = true;
      el.__mkGainNode = gain;
    } catch (e) {}
  }

  function applySpeakerBoost() {
    var g = Math.max(0, Math.min(6, state.speakerBoostPct / 100));
    document.querySelectorAll('audio, video').forEach(function (el) {
      if (!el.__mkHooked && state.speakerBoostPct !== 100) {
        hookSpeakerElement(el);
      }
      if (el.__mkGainNode) {
        try { el.__mkGainNode.gain.value = g; } catch (e) {}
      }
    });
  }

  setInterval(function () {
    if (state.speakerBoostPct !== 100) {
      document.querySelectorAll('audio, video').forEach(hookSpeakerElement);
    }
  }, 1500);

  function stopInjectedAudio() {
    if (currentSource) {
      try { currentSource.stop(); } catch (e) {}
      try { currentSource.disconnect(); } catch (e) {}
      currentSource = null;
    }
  }

  function dataUrlToArrayBuffer(dataUrl) {
    var parts = String(dataUrl || '').split(',');
    if (parts.length < 2) throw new Error('Invalid audio data');
    var bin = atob(parts[1]);
    var len = bin.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes.buffer;
  }

  function playAudioDataUrl(dataUrl, loop) {
    var ac = ensureCtx();
    if (!ac) return Promise.resolve(false);
    stopInjectedAudio();
    return Promise.resolve()
      .then(function () { return dataUrlToArrayBuffer(dataUrl); })
      .then(function (ab) { return ac.decodeAudioData(ab); })
      .then(function (audioBuffer) {
        var src = ac.createBufferSource();
        src.buffer = audioBuffer;
        src.loop = Boolean(loop);
        src.connect(audioBus);
        src.onended = function () {
          if (currentSource === src) currentSource = null;
        };
        currentSource = src;
        src.start(0);
        return true;
      })
      .catch(function () {
        return false;
      });
  }

  function playTestChime() {
    var ac = ensureCtx();
    if (!ac) return;
    var notes = [392.0, 523.25, 659.25, 783.99];
    var now = ac.currentTime;
    notes.forEach(function (freq, idx) {
      var osc = ac.createOscillator();
      var env = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.16);
      env.gain.setValueAtTime(0.001, now + idx * 0.16);
      env.gain.exponentialRampToValueAtTime(0.55, now + idx * 0.16 + 0.02);
      env.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.16 + 0.36);
      osc.connect(env);
      env.connect(audioBus);
      osc.start(now + idx * 0.16);
      osc.stop(now + idx * 0.16 + 0.4);
    });
  }

  function wrapGetUserMedia() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    if (navigator.mediaDevices.getUserMedia.__mkWrapped) return;

    var originalGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

    var wrapped = function (constraints) {
      var wantsAudio = Boolean(constraints && constraints.audio);
      return originalGetUserMedia(constraints).then(function (rawStream) {
        if (!wantsAudio) return rawStream;
        var audioTracks = rawStream.getAudioTracks();
        if (!audioTracks || audioTracks.length === 0) return rawStream;

        try {
          var ac = ensureCtx();
          if (!ac) return rawStream;

          var rawAudioOnly = new MediaStream(audioTracks);
          var micSrc = ac.createMediaStreamSource(rawAudioOnly);
          var micGain = ac.createGain();
          var bass = ac.createBiquadFilter();
          bass.type = 'lowshelf';
          bass.frequency.value = 140;

          var limiter = ac.createDynamicsCompressor();
          limiter.threshold.value = -2;
          limiter.knee.value = 10;
          limiter.ratio.value = 14;
          limiter.attack.value = 0.003;
          limiter.release.value = 0.15;

          var dest = ac.createMediaStreamDestination();

          micSrc.connect(micGain);
          micGain.connect(bass);
          audioBus.connect(bass);
          bass.connect(limiter);
          limiter.connect(dest);

          var session = {
            closed: false,
            micGain: micGain,
            bass: bass,
            limiter: limiter,
            dest: dest,
            rawTracks: audioTracks
          };
          syncSessionParams(session);
          activeSessions.push(session);

          var outTrack = dest.stream.getAudioTracks()[0];
          var origStop = outTrack.stop.bind(outTrack);
          outTrack.stop = function () {
            session.closed = true;
            try { audioBus.disconnect(bass); } catch (e) {}
            try { micSrc.disconnect(); } catch (e) {}
            audioTracks.forEach(function (t) { try { t.stop(); } catch (e) {} });
            origStop();
          };

          var outStream = new MediaStream();
          outStream.addTrack(outTrack);
          rawStream.getVideoTracks().forEach(function (vt) {
            outStream.addTrack(vt);
          });
          return outStream;
        } catch (err) {
          return rawStream;
        }
      });
    };

    wrapped.__mkWrapped = true;
    try {
      navigator.mediaDevices.getUserMedia = wrapped;
    } catch (e) {
      try {
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
          value: wrapped,
          configurable: true,
          writable: true
        });
      } catch (e2) {}
    }
  }

  wrapGetUserMedia();
  setInterval(wrapGetUserMedia, 1000);

  function postStatus() {
    activeSessions = activeSessions.filter(function (s) { return s && !s.closed; });
    window.postMessage({
      source: 'MK_BOOSTER_PAGE',
      type: 'STATUS',
      status: {
        hooked: true,
        activeCallStreams: activeSessions.length,
        micBoostPct: state.micBoostPct,
        audioBoostPct: state.audioBoostPct,
        speakerBoostPct: state.speakerBoostPct,
        bassDb: state.bassDb,
        micMuted: state.micMuted,
        monitorAudio: state.monitorAudio,
        playing: Boolean(currentSource)
      }
    }, '*');
  }

  // Public global API for Android WebView evaluateJavascript & direct scripts
  window.__mkSetMicBoost = function (pct) {
    state.micBoostPct = Math.max(0, Math.min(600, Number(pct) || 0));
    syncAllParams();
    postStatus();
  };
  window.__mkSetAudioBoost = function (pct) {
    state.audioBoostPct = Math.max(0, Math.min(600, Number(pct) || 0));
    syncAllParams();
    postStatus();
  };
  window.__mkSetSpeakerBoost = function (pct) {
    state.speakerBoostPct = Math.max(0, Math.min(600, Number(pct) || 100));
    applySpeakerBoost();
    postStatus();
  };
  window.__mkSetBoostPercent = function (pct) {
    var v = Math.max(0, Math.min(600, Number(pct) || 100));
    state.micBoostPct = v;
    state.audioBoostPct = v;
    state.speakerBoostPct = v;
    syncAllParams();
    applySpeakerBoost();
    postStatus();
  };
  window.__mkSetBassDb = function (db) {
    state.bassDb = Math.max(-12, Math.min(18, Number(db) || 0));
    syncAllParams();
    postStatus();
  };
  window.__mkSetMicMuted = function (muted) {
    state.micMuted = Boolean(muted);
    syncAllParams();
    postStatus();
  };
  window.__mkSetMonitorAudio = function (enabled) {
    state.monitorAudio = Boolean(enabled);
    syncAllParams();
    postStatus();
  };
  window.__mkPlayAudioDataUrl = playAudioDataUrl;
  window.__mkPlayTestChime = playTestChime;
  window.__mkStopInjectedAudio = function () {
    stopInjectedAudio();
    postStatus();
  };
  window.__mkGetBoosterStatus = function () {
    activeSessions = activeSessions.filter(function (s) { return s && !s.closed; });
    return {
      hooked: true,
      activeCallStreams: activeSessions.length,
      playing: Boolean(currentSource),
      micBoostPct: state.micBoostPct,
      audioBoostPct: state.audioBoostPct,
      speakerBoostPct: state.speakerBoostPct,
      bassDb: state.bassDb,
      micMuted: state.micMuted
    };
  };

  // Listen to bridge.js (Chrome / Quetta / Kiwi / Mises extension popup commands)
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.source !== 'MK_BOOSTER_BRIDGE') return;
    switch (data.type) {
      case 'SET_MIC_BOOST':
        window.__mkSetMicBoost(data.percent);
        break;
      case 'SET_AUDIO_BOOST':
        window.__mkSetAudioBoost(data.percent);
        break;
      case 'SET_SPEAKER_BOOST':
        window.__mkSetSpeakerBoost(data.percent);
        break;
      case 'SET_ALL_BOOST':
        window.__mkSetBoostPercent(data.percent);
        break;
      case 'SET_BASS':
        window.__mkSetBassDb(data.db);
        break;
      case 'SET_MIC_MUTED':
        window.__mkSetMicMuted(data.muted);
        break;
      case 'SET_MONITOR_AUDIO':
        window.__mkSetMonitorAudio(data.enabled);
        break;
      case 'PLAY_AUDIO_DATA_URL':
        playAudioDataUrl(data.dataUrl, data.loop).then(postStatus);
        break;
      case 'PLAY_TEST_CHIME':
        playTestChime();
        postStatus();
        break;
      case 'STOP_INJECTED_AUDIO':
        window.__mkStopInjectedAudio();
        break;
      case 'GET_STATUS':
        postStatus();
        break;
    }
  });
})();