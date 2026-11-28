// Unified Keyboard, Mouse/Trackpad & Automatic Touch Input Controller for iPadOS Safari & Desktop.
// Produces the exact 6-field input frame expected by stepGame() and discrete edge actions.

const CODE_TO_DIR = {
  KeyW: 'up',
  ArrowUp: 'up',
  KeyS: 'down',
  ArrowDown: 'down',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
};

const KEY_TO_DIR = {
  w: 'up',
  W: 'up',
  ArrowUp: 'up',
  s: 'down',
  S: 'down',
  ArrowDown: 'down',
  a: 'left',
  A: 'left',
  ArrowLeft: 'left',
  d: 'right',
  D: 'right',
  ArrowRight: 'right',
};

function isEditableTarget(target) {
  const tag = target?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function resolveDirection(e) {
  return CODE_TO_DIR[e.code] || KEY_TO_DIR[e.key] || null;
}

function isInteractiveModalControl(target) {
  return Boolean(target?.closest?.('.modal:not(.hidden) button:not(:disabled), .modal:not(.hidden) [role="button"]'));
}

function shouldPreventSafariKeyScroll(e) {
  const code = e.code || '';
  const key = e.key || '';
  return (
    code === 'Space' ||
    key === ' ' ||
    code.startsWith('Arrow') ||
    key.startsWith('Arrow')
  );
}

export class InputController {
  constructor({
    canvas = null,
    win = typeof window !== 'undefined' ? window : null,
    doc = typeof document !== 'undefined' ? document : null,
    onAction = null,
  } = {}) {
    this.canvas = canvas;
    this.win = win;
    this.doc = doc;
    this.onAction = typeof onAction === 'function' ? onAction : null;

    this.keysDown = new Set();
    this.dashQueued = false;
    this.overdriveQueued = false;
    this.edgeActions = [];

    this.manualAimHold = false;
    this.pointerClient = null;
    this.touchActive = false;
    this._lastTouchMs = -Infinity;
    this._seenPointerEvents = false;

    this.stick = {
      active: false,
      touchId: null,
      originX: 0,
      originY: 0,
      currentX: 0,
      currentY: 0,
      radius: 52,
      deadzone: 6,
      dx: 0,
      dy: 0,
    };

    this._listeners = [];
    this._bindEvents();
  }

  _listen(target, type, fn, opts) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn, opts);
    this._listeners.push({ target, type, fn, opts });
  }

  _emitAction(action) {
    this.edgeActions.push(action);
    if (this.onAction) {
      this.onAction(action);
    }
  }

  _resetHeldInputs() {
    this.keysDown.clear();
    this.manualAimHold = false;
    this.stick.active = false;
    this.stick.touchId = null;
    this.stick.dx = 0;
    this.stick.dy = 0;
  }

  _getCanvasRect(viewport) {
    if (this.canvas && typeof this.canvas.getBoundingClientRect === 'function') {
      const r = this.canvas.getBoundingClientRect();
      if (r && Number.isFinite(r.left) && Number.isFinite(r.top)) {
        return r;
      }
    }
    return {
      left: 0,
      top: 0,
      width: viewport?.width || 1280,
      height: viewport?.height || 720,
    };
  }

  _bindEvents() {
    const win = this.win;
    const doc = this.doc;
    const canvas = this.canvas;

    // Keyboard listeners
    this._listen(win, 'keydown', (e) => {
      if (!e) return;
      if (isEditableTarget(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const code = e.code || '';
      const key = e.key || '';
      const isSpace = code === 'Space' || key === ' ';
      const allowModalSpace = isSpace && isInteractiveModalControl(e.target);

      if (shouldPreventSafariKeyScroll(e) && !allowModalSpace) {
        e.preventDefault?.();
      }

      const dir = resolveDirection(e);
      if (dir) {
        this.keysDown.add(dir);
        if (!this.stick.active) {
          this.touchActive = false;
        }
        return;
      }

      if (e.repeat) return;

      if (allowModalSpace) return;

      if (code === 'Space' || code === 'ShiftLeft' || code === 'ShiftRight' || key === ' ' || key === 'Shift') {
        if (!this.stick.active) this.touchActive = false;
        this.dashQueued = true;
        this._emitAction({ type: 'dash' });
      } else if (code === 'KeyE' || key === 'e' || key === 'E') {
        if (!this.stick.active) this.touchActive = false;
        this.overdriveQueued = true;
        this._emitAction({ type: 'overdrive' });
      } else if (code === 'KeyQ' || key === 'q' || key === 'Q') {
        if (!this.stick.active) this.touchActive = false;
        this._emitAction({ type: 'toggleAim' });
      } else if (code === 'Digit1' || code === 'Numpad1' || key === '1') {
        this._emitAction({ type: 'pickUpgrade', index: 0 });
      } else if (code === 'Digit2' || code === 'Numpad2' || key === '2') {
        this._emitAction({ type: 'pickUpgrade', index: 1 });
      } else if (code === 'Digit3' || code === 'Numpad3' || key === '3') {
        this._emitAction({ type: 'pickUpgrade', index: 2 });
      } else if (code === 'KeyP' || code === 'Escape' || key === 'p' || key === 'P' || key === 'Escape') {
        this._emitAction({ type: 'togglePause' });
      } else if (code === 'KeyR' || key === 'r' || key === 'R') {
        this._emitAction({ type: 'restart' });
      } else if (code === 'KeyM' || key === 'm' || key === 'M') {
        this._emitAction({ type: 'toggleMute' });
      }
    });

    this._listen(win, 'keyup', (e) => {
      if (!e) return;
      const dir = resolveDirection(e);
      if (dir) this.keysDown.delete(dir);
    });

    // Pointer / Mouse handlers (guarding against iPadOS synthetic mouse events from touch)
    const handlePointerDown = (e, fromPointerEvent) => {
      if (!e) return;
      if (fromPointerEvent) {
        this._seenPointerEvents = true;
        if (e.pointerType === 'touch') {
          this.touchActive = true;
          this._lastTouchMs = Date.now();
          return;
        }
      } else if (this._seenPointerEvents || Date.now() - this._lastTouchMs < 800) {
        return;
      }

      this.touchActive = false;
      if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
        this.pointerClient = { x: e.clientX, y: e.clientY };
      }

      if (e.button === 0) {
        this.manualAimHold = true;
      } else if (e.button === 2) {
        e.preventDefault?.();
        this.dashQueued = true;
        this._emitAction({ type: 'dash' });
      }
    };

    const handlePointerMove = (e, fromPointerEvent) => {
      if (!e) return;
      if (fromPointerEvent) {
        this._seenPointerEvents = true;
        if (e.pointerType === 'touch') {
          return;
        }
      } else if (this._seenPointerEvents || Date.now() - this._lastTouchMs < 800) {
        return;
      }

      if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
        this.pointerClient = { x: e.clientX, y: e.clientY };
      }
    };

    const handlePointerUp = (e, fromPointerEvent) => {
      if (!e) return;
      if (fromPointerEvent && e.pointerType === 'touch') return;
      if (!fromPointerEvent && this._seenPointerEvents) return;
      if (e.button === 0) {
        this.manualAimHold = false;
      }
    };

    this._listen(canvas, 'pointerdown', (e) => handlePointerDown(e, true));
    this._listen(win, 'pointermove', (e) => handlePointerMove(e, true));
    this._listen(win, 'pointerup', (e) => handlePointerUp(e, true));
    this._listen(win, 'pointercancel', (e) => handlePointerUp(e, true));

    // Fallback mouse listeners for minimal mock environments without PointerEvents
    this._listen(canvas, 'mousedown', (e) => handlePointerDown(e, false));
    this._listen(win, 'mousemove', (e) => handlePointerMove(e, false));
    this._listen(win, 'mouseup', (e) => handlePointerUp(e, false));

    // Safari context menu & trackpad/pinch zoom prevention on canvas
    this._listen(canvas, 'contextmenu', (e) => e?.preventDefault?.());
    this._listen(
      canvas,
      'wheel',
      (e) => {
        if (e?.ctrlKey) e.preventDefault?.();
      },
      { passive: false }
    );
    this._listen(canvas, 'gesturestart', (e) => e?.preventDefault?.(), { passive: false });
    this._listen(canvas, 'gesturechange', (e) => e?.preventDefault?.(), { passive: false });
    this._listen(canvas, 'gestureend', (e) => e?.preventDefault?.(), { passive: false });

    // Direct touch on canvas -> automatic touch mode + floating left virtual thumbstick
    this._listen(
      canvas,
      'touchstart',
      (e) => {
        if (!e) return;
        this.touchActive = true;
        this._lastTouchMs = Date.now();
        e.preventDefault?.();

        const rect = this._getCanvasRect();
        const touches = e.changedTouches || [];
        for (let i = 0; i < touches.length; i++) {
          const touch = touches[i];
          const lx = touch.clientX - rect.left;
          const ly = touch.clientY - rect.top;
          if (this.stick.touchId === null && (rect.width <= 0 || lx <= rect.width * 0.65)) {
            this.stick.touchId = touch.identifier;
            this.stick.active = true;
            this.stick.originX = lx;
            this.stick.originY = ly;
            this.stick.currentX = lx;
            this.stick.currentY = ly;
            this.stick.dx = 0;
            this.stick.dy = 0;
          }
        }
      },
      { passive: false }
    );

    this._listen(
      canvas,
      'touchmove',
      (e) => {
        if (!e) return;
        this._lastTouchMs = Date.now();
        if (this.stick.touchId === null) return;
        const rect = this._getCanvasRect();
        const touches = e.changedTouches || [];
        for (let i = 0; i < touches.length; i++) {
          const touch = touches[i];
          if (touch.identifier !== this.stick.touchId) continue;
          e.preventDefault?.();

          const lx = touch.clientX - rect.left;
          const ly = touch.clientY - rect.top;
          const ox = lx - this.stick.originX;
          const oy = ly - this.stick.originY;
          const dist = Math.hypot(ox, oy);
          const radius = this.stick.radius;
          const deadzone = this.stick.deadzone;

          if (dist > radius && dist > 1e-6) {
            const scale = radius / dist;
            this.stick.currentX = this.stick.originX + ox * scale;
            this.stick.currentY = this.stick.originY + oy * scale;
          } else {
            this.stick.currentX = lx;
            this.stick.currentY = ly;
          }

          if (dist <= deadzone || dist <= 1e-6) {
            this.stick.dx = 0;
            this.stick.dy = 0;
          } else {
            const mag = Math.min(1, (dist - deadzone) / Math.max(1, radius - deadzone));
            this.stick.dx = (ox / dist) * mag;
            this.stick.dy = (oy / dist) * mag;
          }
          break;
        }
      },
      { passive: false }
    );

    const handleTouchEnd = (e) => {
      if (!e) return;
      this._lastTouchMs = Date.now();
      if (this.stick.touchId === null) return;
      const touches = e.changedTouches || [];
      for (let i = 0; i < touches.length; i++) {
        if (touches[i].identifier === this.stick.touchId) {
          this.stick.touchId = null;
          this.stick.active = false;
          this.stick.dx = 0;
          this.stick.dy = 0;
          break;
        }
      }
    };

    this._listen(canvas, 'touchend', handleTouchEnd, { passive: false });
    this._listen(canvas, 'touchcancel', handleTouchEnd, { passive: false });
    this._listen(win, 'touchend', handleTouchEnd);
    this._listen(win, 'touchcancel', handleTouchEnd);

    // Focus / visibility loss recovery
    this._listen(win, 'blur', () => this._resetHeldInputs());
    this._listen(doc, 'visibilitychange', () => {
      if (doc?.hidden) this._resetHeldInputs();
    });
  }

  getFrameInput(camera, viewport) {
    const kbX = (this.keysDown.has('right') ? 1 : 0) - (this.keysDown.has('left') ? 1 : 0);
    const kbY = (this.keysDown.has('down') ? 1 : 0) - (this.keysDown.has('up') ? 1 : 0);

    let moveX = kbX + (this.stick.active ? this.stick.dx : 0);
    let moveY = kbY + (this.stick.active ? this.stick.dy : 0);
    const mag = Math.hypot(moveX, moveY);
    if (mag > 1) {
      moveX /= mag;
      moveY /= mag;
    }

    const dashPressed = this.dashQueued;
    const overdrivePressed = this.overdriveQueued;
    this.dashQueued = false;
    this.overdriveQueued = false;

    const rect = this._getCanvasRect(viewport);
    const vw = viewport?.width || rect.width || 1280;
    const vh = viewport?.height || rect.height || 720;
    const zoom = viewport?.zoom || 1;
    const camX = camera?.x ?? 0;
    const camY = camera?.y ?? 0;

    let aimWorld;
    if (this.pointerClient) {
      const sx = this.pointerClient.x - rect.left;
      const sy = this.pointerClient.y - rect.top;
      aimWorld = {
        x: camX + (sx - vw * 0.5) / zoom,
        y: camY + (sy - vh * 0.5) / zoom,
      };
    } else {
      aimWorld = { x: camX + 120, y: camY };
    }

    return {
      moveX,
      moveY,
      dashPressed,
      overdrivePressed,
      manualAimHold: this.manualAimHold,
      aimWorld,
    };
  }

  consumeEdgeActions() {
    if (this.edgeActions.length === 0) return [];
    const actions = this.edgeActions.slice();
    this.edgeActions.length = 0;
    return actions;
  }

  isTouchActive() {
    return this.touchActive;
  }

  getTouchOverlayState() {
    return {
      active: this.touchActive,
      stick: { ...this.stick },
    };
  }

  destroy() {
    for (let i = 0; i < this._listeners.length; i++) {
      const { target, type, fn, opts } = this._listeners[i];
      if (target && typeof target.removeEventListener === 'function') {
        target.removeEventListener(type, fn, opts);
      }
    }
    this._listeners.length = 0;
    this._resetHeldInputs();
    this.edgeActions.length = 0;
  }
}

export function createInputController(options = {}) {
  return new InputController(options);
}
