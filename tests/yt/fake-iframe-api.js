// Test stand-in for https://www.youtube.com/iframe_api: a tiny YT.Player that drives the fake embed page
// through the same widget postMessage protocol as the real www-widgetapi.js.
(() => {
  class Player {
    constructor(el, o) {
      this.o = o; this.s = { currentTime: 0, duration: 0, playerState: -1, playbackRate: 1, videoData: {} };
      const q = new URLSearchParams({ enablejsapi: '1', origin: o.playerVars?.origin || location.origin, ...(o.playerVars?.start ? { start: o.playerVars.start } : {}) });
      const f = this.f = document.createElement('iframe');
      f.src = `${o.host || 'https://www.youtube.com'}/embed/${o.videoId}?${q}`;
      f.id = (typeof el === 'string' ? el : el.id) || 'widget2';
      (typeof el === 'string' ? document.getElementById(el) : el).replaceWith(f);
      this.host = new URL(f.src).origin;
      let heard = false, timer;
      f.addEventListener('load', () => { timer = setInterval(() => heard ? clearInterval(timer) : this.send({ event: 'listening' }), 100); });
      addEventListener('message', e => {
        if (e.source !== f.contentWindow) return;
        const d = JSON.parse(e.data); heard = true;
        if (d.info && typeof d.info === 'object') Object.assign(this.s, d.info);
        const ev = o.events || {};
        if (d.event === 'onReady') ev.onReady?.({ target: this });
        if (d.event === 'onStateChange') { this.s.playerState = d.info; ev.onStateChange?.({ target: this, data: d.info }); }
        if (d.event === 'onPlaybackRateChange') { this.s.playbackRate = d.info; ev.onPlaybackRateChange?.({ target: this, data: d.info }); }
        if (d.event === 'onError') ev.onError?.({ target: this, data: d.info });
      });
    }
    send(o) { this.f.contentWindow?.postMessage(JSON.stringify({ ...o, id: 1, channel: 'widget' }), this.host); }
    cmd(func, args = []) { this.send({ event: 'command', func, args }); }
    playVideo() { this.cmd('playVideo'); } pauseVideo() { this.cmd('pauseVideo'); }
    seekTo(t, a) { this.cmd('seekTo', [t, a]); } setPlaybackRate(r) { this.cmd('setPlaybackRate', [r]); }
    getCurrentTime() { return this.s.currentTime; } getDuration() { return this.s.duration; }
    getPlayerState() { return this.s.playerState; } getPlaybackRate() { return this.s.playbackRate; }
    getVideoData() { return this.s.videoData; } getIframe() { return this.f; } destroy() { this.f.remove(); }
  }
  window.YT = { Player, PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 }, fake: true };
  setTimeout(() => window.onYouTubeIframeAPIReady?.(), 0);
})();
