import { createGame } from './game/game.js';
import { createRenderer } from './render.js';
import { createView } from './ui/view.js';
import { createAnnouncer } from './ui/announcer.js';
import { startLoop } from './engine/loop.js';
import { bindInput } from './engine/input.js';
import { fitCanvas } from './engine/canvas.js';
import { themeColor, themeTextColor } from './ui/theme.js';
import { createCuePicker } from './audio/cue.js';
import { createSynth } from './audio/synth.js';
import { loadBest, settleBest } from './best.js';
import { COUNTDOWN } from './game/config.js';

const MUTE_KEY = 'cross-to-the-mess:muted';
const storage = () => localStorage;

function loadMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveMuted(muted) {
  try {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    // Ignore storage errors in private mode.
  }
}

// <cross-to-the-mess seed="123" theme="blue"></cross-to-the-mess>
// Both attributes are optional. Leave out `seed` for a new campus every visit,
// and `theme` to follow the visitor's Channel i theme colour.
class CrossToTheMess extends HTMLElement {
  connectedCallback() {
    if (this.teardown) return;
    const root = this.shadowRoot || this.attachShadow({ mode: 'open' });
    const view = createView(root);
    const announcer = createAnnouncer(view.announce);
    const accent = themeColor(this.getAttribute('theme'));
    this.style.setProperty('--accent', accent);
    this.style.setProperty('--accent-text', themeTextColor(accent));

    const seedAttr = Number(this.getAttribute('seed'));
    const seed = seedAttr > 0 ? seedAttr : Math.floor(Math.random() * 2147483646) + 1;

    const cues = createCuePicker({ muted: loadMuted() });
    const synth = createSynth();
    view.setMuted(cues.isMuted());

    const unlockAudio = () => {
      if (!cues.isMuted()) synth.unlock();
    };
    window.addEventListener('keydown', unlockAudio);
    view.canvas.addEventListener('pointerdown', unlockAudio);
    view.canvas.addEventListener('touchstart', unlockAudio, { passive: true });

    view.muteButton.addEventListener('click', () => {
      const next = !cues.isMuted();
      cues.setMuted(next);
      saveMuted(next);
      view.setMuted(next);
      if (next) synth.suspend();
      else synth.unlock();
      view.canvas.focus();
    });

    const game = createGame({
      seed,
      best: loadBest(storage),
      onEvent(type, data) {
        if (type === 'over') {
          // Another tab may have saved a higher best while this one was open.
          Object.assign(data, settleBest(storage, data.best, data.newBest));
          game.state.best = data.best;
        }
        announcer.handle(type, data);
        const cue = cues.pick(type, data, game.state, document.hidden || !visible);
        if (cue) synth.play(cue, data?.dir);

        if (type === 'start') {
          view.hideToast();
          view.hideOverlay();
        } else if (type === 'arrive') {
          view.hideToast();
        } else if (type === 'toast') {
          view.toast(data);
        } else if (type === 'pause') {
          synth.suspend();
          view.count(0);
          view.setPaused();
          view.showOverlay('Paused', 'The mess clock has stopped too. Lucky you.', 'Resume');
        } else if (type === 'countdown') {
          if (data === COUNTDOWN) {
            // Resume was just pressed: still inside the click or key press,
            // which browsers need before they play sound again.
            unlockAudio();
            view.hideOverlay();
            view.canvas.focus();
          }
          view.count(data);
        } else if (type === 'resume') {
          view.count(0);
        } else if (type === 'over') {
          view.showOverlay(data.title, `${data.text} ${data.newBest ? 'New best!' : `Best: ${data.best}.`}`, 'Run again');
        }
        syncLoop();
      },
    });

    view.pauseButton.addEventListener('click', () => game.pause());

    const renderer = createRenderer(view.canvas);
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let still = motion?.matches ?? false;
    const onMotionChange = (event) => {
      still = event.matches;
      // Paused games have no animation frame scheduled.
      renderer.draw(game.state, still);
    };
    motion?.addEventListener?.('change', onMotionChange);
    const unfit = fitCanvas(view.canvas, (size) => {
      renderer.resize(size);
      renderer.draw(game.state, still);
    });

    const input = {
      surface: view.canvas,
      onMove: (dc, dr) => game.move(dc, dr),
      onHold: (dc, dr) => game.hold(dc, dr),
      onPause: () => (game.state.paused ? game.resume() : game.pause()),
    };

    // No start button: the board is live straight away and the first move
    // starts the stopwatch.
    const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    const prompt = touch ? 'Swipe or tap to start running' : 'Press an arrow key to start running';
    view.prompt(prompt);
    announcer.handle('toast', prompt);

    view.overlayButton.addEventListener('click', () => {
      if (game.state.mode === 'over') game.restart();
      else game.resume();
      view.canvas.focus();
    });

    function finalFrameReached() {
      return game.state.mode === 'over' && game.state.shake === 0;
    }

    const loop = startLoop({
      step(dt) {
        game.step(dt);
        if (finalFrameReached()) loop.stop();
      },
      draw: () => {
        if (game.state.banner) renderer.setKeepOut(view.keepOutRects());
        renderer.draw(game.state, still);
        view.hud(game.state);
      },
    });

    let visible = false;
    let unbind;
    function syncLoop() {
      const inView = visible && !document.hidden;
      if (inView && !unbind) unbind = bindInput(input);
      if (!inView && unbind) {
        unbind();
        unbind = null;
        synth.silence();
      }
      if (inView && !game.state.paused && !finalFrameReached()) loop.start();
      else loop.stop();
    }

    // A run pauses when the board scrolls off screen, so it can't carry on
    // unseen when it scrolls back.
    const observer = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1].isIntersecting;
      if (!visible) game.pause();
      syncLoop();
    });
    observer.observe(view.canvas);

    const onVisibilityChange = () => {
      if (document.hidden) {
        game.pause();
        synth.suspend();
      }
      syncLoop();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    // Another window took the keys. Focus moving into a frame on this same
    // page blurs the window too, but the board is still in front of the player.
    const onBlur = () => {
      if (document.activeElement?.tagName === 'IFRAME') return;
      game.pause();
    };
    window.addEventListener('blur', onBlur);

    this.game = game;
    this.teardown = () => {
      observer.disconnect();
      observer.takeRecords();
      loop.stop();
      unbind?.();
      unfit();
      motion?.removeEventListener?.('change', onMotionChange);
      announcer.stop();
      view.destroy();
      synth.suspend();
      window.removeEventListener('keydown', unlockAudio);
      view.canvas.removeEventListener('pointerdown', unlockAudio);
      view.canvas.removeEventListener('touchstart', unlockAudio);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onBlur);
    };
  }

  disconnectedCallback() {
    if (this.teardown) this.teardown();
    this.teardown = null;
  }
}

if (!customElements.get('cross-to-the-mess')) customElements.define('cross-to-the-mess', CrossToTheMess);
