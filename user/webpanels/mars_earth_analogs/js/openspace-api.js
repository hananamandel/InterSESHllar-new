/**
 * OpenSpace JavaScript API 1.0.0 Client Wrapper
 * Handles WebSocket communication with OpenSpace on ws://localhost:4682
 */

class OpenSpaceClient {
  constructor(host = "localhost", port = 4682) {
    this.host = host;
    this.port = port;
    this.ws = null;
    this.connected = false;
    this.nextTopicId = 0;
    this.callbacks = {};
    this.onConnectListeners = [];
    this.onDisconnectListeners = [];
    this.reconnectDelayMs = 1500;
    this._reconnectTimer = null;
    this._manualDisconnect = false;
    this._connectPromise = null;
  }

  get isConnected() {
    return this.connected;
  }

  onConnect(fn) {
    this.onConnectListeners.push(fn);
  }

  onDisconnect(fn) {
    this.onDisconnectListeners.push(fn);
  }

  _flushPendingCallbacks(fallbackValue = null) {
    const entries = Object.values(this.callbacks);
    this.callbacks = {};
    entries.forEach((entry) => {
      if (entry && entry.timer) clearTimeout(entry.timer);
      if (entry && typeof entry.resolve === "function") {
        try {
          entry.resolve(fallbackValue);
        } catch (e) {
          // Ignore callback settlement errors
        }
      }
    });
  }

  _scheduleReconnect() {
    if (this._manualDisconnect || this._reconnectTimer) return;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (!this.connected && !this._manualDisconnect) {
        this.connect();
      }
    }, this.reconnectDelayMs);
  }

  connect() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return this._connectPromise || Promise.resolve(this.connected);
    }
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._manualDisconnect = false;

    this._connectPromise = new Promise((resolve) => {
      try {
        const url = `ws://${this.host}:${this.port}`;
        const ws = new WebSocket(url);
        this.ws = ws;
        let settled = false;
        const finish = (ok) => {
          if (!settled) {
            settled = true;
            this._connectPromise = null;
            resolve(ok);
          }
        };

        ws.onopen = () => {
          if (this.ws !== ws) return;
          this.connected = true;
          try {
            const handshake = {
              type: "apiHandshake",
              apiVersion: { major: 1, minor: 0, patch: 0 }
            };
            ws.send(JSON.stringify(handshake));
          } catch (e) {
            console.warn("Failed sending OpenSpace handshake:", e);
          }
          this.onConnectListeners.forEach((fn) => {
            try { fn(); } catch (e) { console.warn("onConnect listener error:", e); }
          });
          finish(true);
        };

        ws.onmessage = (event) => {
          if (this.ws !== ws) return;
          try {
            const data = JSON.parse(event.data);
            if (data.topic !== undefined && this.callbacks[data.topic]) {
              const entry = this.callbacks[data.topic];
              delete this.callbacks[data.topic];
              if (entry.timer) clearTimeout(entry.timer);
              entry.resolve(data.payload);
            }
          } catch (e) {
            console.warn("Message parsing error:", e);
          }
        };

        ws.onclose = () => {
          if (this.ws !== ws) return;
          const wasConnected = this.connected;
          this.connected = false;
          this._flushPendingCallbacks(null);
          if (wasConnected) {
            this.onDisconnectListeners.forEach((fn) => {
              try { fn(); } catch (e) { console.warn("onDisconnect listener error:", e); }
            });
          }
          finish(false);
          this._scheduleReconnect();
        };

        ws.onerror = (err) => {
          console.warn("OpenSpace WebSocket connection error (is OpenSpace running?):", err);
          if (this.ws === ws && ws.readyState !== WebSocket.OPEN) {
            finish(false);
          }
        };
      } catch (err) {
        console.warn("WebSocket init failed:", err);
        this._connectPromise = null;
        this._scheduleReconnect();
        resolve(false);
      }
    });

    return this._connectPromise;
  }

  executeLuaScript(script, returns = false, timeoutMs = 4000) {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (this.connected && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
        this.connected = false;
        this._flushPendingCallbacks(null);
        this._scheduleReconnect();
      } else if (!this.connected) {
        this._scheduleReconnect();
      }
      console.log("[Simulation] Lua script executed:", script);
      return Promise.resolve(null);
    }
    const topic = this.nextTopicId++;
    const payload = {
      topic: topic,
      type: "luascript",
      payload: {
        script: script,
        return: returns,
        shouldBeSynchronized: true
      }
    };
    return new Promise((resolve) => {
      if (returns) {
        const timer = setTimeout(() => {
          if (this.callbacks[topic]) {
            delete this.callbacks[topic];
            resolve(null);
          }
        }, Math.max(500, timeoutMs));
        this.callbacks[topic] = { resolve, timer };
      }
      try {
        this.ws.send(JSON.stringify(payload));
        if (!returns) resolve(true);
      } catch (err) {
        console.warn("Failed sending Lua script over WebSocket:", err);
        if (returns && this.callbacks[topic]) {
          clearTimeout(this.callbacks[topic].timer);
          delete this.callbacks[topic];
        }
        this.connected = false;
        this._flushPendingCallbacks(null);
        this._scheduleReconnect();
        resolve(null);
      }
    });
  }

  setPropertyValue(property, value) {
    if (!this.connected || !this.ws) {
      console.log(`[Simulation] Set property ${property} = ${value}`);
      return;
    }
    // Safe execution: only set if property actually exists in scene to avoid OpenSpace GUI error popups
    const luaVal = typeof value === "boolean" ? (value ? "true" : "false") : JSON.stringify(value);
    const luaScript = `if openspace.hasProperty('${property}') then openspace.setPropertyValueSingle('${property}', ${luaVal}) end`;
    this.executeLuaScript(luaScript, false);
  }

  flyToGeo(globe, lat, lon, alt = 650000, duration = 3.5) {
    const script = `
      if openspace.navigation and openspace.navigation.setFocus then
        openspace.navigation.setFocus('${globe}')
      end
      openspace.navigation.flyToGeo('${globe}', ${lat}, ${lon}, ${alt}, ${duration})
    `;
    return this.executeLuaScript(script);
  }

  sendLua(script) {
    return this.executeLuaScript(script, false);
  }
}

window.OpenSpaceClient = OpenSpaceClient;
window.OpenSpaceAPI = OpenSpaceClient;
