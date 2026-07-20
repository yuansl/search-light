import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import SearchLightExt from './search-light.js';

const RESULT_PATH = GLib.getenv('SEARCH_LIGHT_DEVKIT_RESULT');

export default class SearchLightDevkitExtension extends SearchLightExt {
  _recordResult(result) {
    if (this._devkitFinished) return;
    this._devkitFinished = true;
    GLib.file_set_contents(RESULT_PATH, `${result}\n`);
  }

  _onKeyFocusChanged(previous) {
    this._insideDevkitFocusCallback = true;
    try {
      super._onKeyFocusChanged(previous);
    } finally {
      this._insideDevkitFocusCallback = false;
    }
  }

  _release_ui() {
    if (this._insideDevkitFocusCallback && this._entry) {
      this._recordResult('fail: search UI released inside key-focus callback');
      return;
    }
    super._release_ui();
  }

  _add_events() {
    super._add_events();
    if (this._devkitFailEventSetup) {
      throw new Error('injected event setup failure');
    }
  }

  enable() {
    this._devkitFinished = false;
    super.enable();

    this._devkitShowId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      100,
      () => {
        this._devkitShowId = null;
        this.show();
        if (!this._search) {
          this._recordResult('fail: search UI not acquired');
          return GLib.SOURCE_REMOVE;
        }

        this._search._text.set_text('we');
        global.stage.set_key_focus(null);
        this._devkitHideId = GLib.timeout_add(
          GLib.PRIORITY_DEFAULT,
          1500,
          () => {
            this._devkitHideId = null;
            if (this._entry) {
              this._recordResult('fail: deferred search UI release did not run');
              return GLib.SOURCE_REMOVE;
            }

            this._devkitFailEventSetup = true;
            let showThrew = false;
            try {
              this.show();
            } catch (err) {
              showThrew = true;
            } finally {
              this._devkitFailEventSetup = false;
            }
            if (showThrew) {
              this._recordResult('fail: show propagated an initialization failure');
              return GLib.SOURCE_REMOVE;
            }
            if (this._entry || this._events || this._unredirectDisabled) {
              this._recordResult('fail: show initialization failure was not rolled back');
              return GLib.SOURCE_REMOVE;
            }

            for (let idx = 0; idx < 5; idx++) {
              this.show();
              this.hide();
            }
            this.show();
            if (!this._search || !this._events || !this._unredirectDisabled) {
              this._recordResult('fail: rapid show/hide cycle corrupted state');
              return GLib.SOURCE_REMOVE;
            }
            this._search._text.set_text('terminal');
            this.hide();
            if (this._entry || this._events) {
              this._recordResult('fail: rapid cycle did not release state');
              return GLib.SOURCE_REMOVE;
            }

            Main.overview.hide();
            this._devkitPassId = GLib.timeout_add(
              GLib.PRIORITY_DEFAULT,
              500,
              () => {
                this._devkitPassId = null;
                if (this._unredirectDisabled) {
                  this._recordResult('fail: animation did not restore unredirect');
                } else {
                  this._recordResult('pass');
                }
                return GLib.SOURCE_REMOVE;
              },
            );
            return GLib.SOURCE_REMOVE;
          },
        );
        return GLib.SOURCE_REMOVE;
      },
    );
  }

  disable() {
    for (const id of [
      this._devkitShowId,
      this._devkitHideId,
      this._devkitPassId,
    ]) {
      if (id) GLib.source_remove(id);
    }
    super.disable();
  }
}
