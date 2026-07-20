/* extension.js
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 *
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Graphene from 'gi://Graphene';
import { trySpawnCommandLine } from 'resource:///org/gnome/shell/misc/util.js';

import { Timer } from './timer.js';
import { Style } from './style.js';
import {
  PropertyPatchSet,
  SignalConnectionSet,
  restoreActorBestEffort,
} from './lifecycle.js';

import { TintEffect } from './effects/tint_effect.js';
import { MonochromeEffect } from './effects/monochrome_effect.js';
import { BlurEffect } from './effects/blur_effect.js';

import { schemaId, SettingsKeys } from './preferences/keys.js';
import { KeyboardShortcuts } from './keybinding.js';

import {
  Extension,
  gettext as _,
} from 'resource:///org/gnome/shell/extensions/extension.js';

var SearchLight = GObject.registerClass(
  {},
  class SearchLight extends St.Widget {
    _init() {
      super._init();
      this.name = 'searchLight';
      this.offscreen_redirect = Clutter.OffscreenRedirect.ALWAYS;
      this.layout_manager = new Clutter.BinLayout();
    }
  },
);

export default class SearchLightExt extends Extension {
  enable() {
    this._disabled = false;
    this._focusGeneration = 0;
    this._deferredHideId = null;
    this._deferredHideRequiresFocusOutside = false;
    this._animationGeneration = 0;
    this._extensionState = new PropertyPatchSet();
    this._extensionState.patch(Main.overview, 'graphene', Graphene);
    this._unredirectDisabled = false;

    this._style = new Style();

    this._hiTimer = new Timer('hi-res timer');
    this._hiTimer.initialize(15);

    // for deferred or debounced runs
    this._loTimer = new Timer('lo-res timer');
    this._loTimer.initialize(750);

    this._settings = this.getSettings(schemaId);
    this._settingsKeys = SettingsKeys();

    this._settingsKeys.connectSettings(this._settings, (name, value) => {
      let n = name.replace(/-/g, '_');
      this[n] = value;
      switch (name) {
        case 'show-panel-icon':
          if (this._indicator) {
            this._indicator.visible = value;
          }
          break;
        case 'background-color':
        case 'blur-background':
        case 'panel-icon-color':
          this._updateBlurredBackground();
          this._updateCss();
          break;
        case 'use-animations':
          this._useAnimations = value;
          break;
        case 'animation-speed':
          this._animationSpeed = value;
          break;
        case 'border-radius':
          break;
        case 'shortcut-search':
          this._updateShortcut();
          break;
        case 'secondary-shortcut-search':
          this._updateShortcut2();
          break;
        case 'window-effect': {
          this._updateWindowEffect();
          break;
        }
        case 'window-effect-color': {
          if (this.windowEffect) {
            this.windowEffect.color = this.window_effect_color;
          }
          break;
        }
      }
    });
    Object.keys(this._settingsKeys._keys).forEach((k) => {
      let key = this._settingsKeys.getKey(k);
      let name = k.replace(/-/g, '_');
      this[name] = key.value;
      if (key.options) {
        this[`${name}_options`] = key.options;
      }
      // console.log(`${name} ${key.value}`);
    });

    this._desktopSettings = new Gio.Settings({
      schema_id: 'org.gnome.desktop.background',
    });
    this._desktopSettings.connectObject(
      'changed::picture-uri',
      () => {
        this._updateBlurredBackground();
      },
      this,
    );

    this.mainContainer = new SearchLight();
    this.mainContainer._delegate = this;
    this.container = new St.BoxLayout({
      name: 'searchLightBox',
      orientation: Clutter.Orientation.VERTICAL,
      reactive: true,
      track_hover: true,
      can_focus: true,
    });

    this.hide();
    this.container._delegate = this;

    Main.layoutManager.addChrome(this.mainContainer, {
      affectsStruts: false,
      trackFullscreen: false,
    });

    this.mainContainer.add_child(this.container);

    this._setupBackground();

    this.accel = new KeyboardShortcuts();
    this.accel.enable();
    this.accel2 = new KeyboardShortcuts();
    this.accel2.enable();

    this._updateShortcut();
    this._updateShortcut2();
    this._updateCss();

    this._useAnimations = this._settings.get_boolean('use-animations');
    this._animationSpeed = this._settings.get_double('animation-speed');

    Main.overview.connectObject(
      'overview-showing',
      this._onOverviewShowing.bind(this),
      'overview-hidden',
      this._onOverviewHidden.bind(this),
      this,
    );

    Shell.AppSystem.get_default().connectObject(
      'app-state-changed',
      this._onAppStateChanged.bind(this),
      this,
    );

    global.display.connectObject(
      'window-created',
      (display, win) => {
        if (this._visible) {
          this.mainContainer.opacity = 0;
        }
      },
      this,
    );

    this._loTimer.runOnce(() => {
      // this.show();
    }, 500);

    this._extensionState.patch(Main.overview, 'searchLight', this);

    let _providers = [];

    // deferred startup for providers
    let idx = 0;
    _providers.forEach((p) => {
      this._loTimer.runOnce(() => {
        p.initialize();
      }, idx * 5000);
    });

    this._loTimer.runOnce(() => {
      this._createIndicator();
    }, 1500);
    this._updateProviders();
    this._updateWindowEffect();
    this._updateBlurredBackground();
  }

  disable() {
    this._disabled = true;
    this._animationGeneration++;
    this._cleanup('cancel deferred hide', () => this._cancelDeferredHide());
    this._cleanup('cancel startup timer', () => {
      if (this._startupSeq) this._hiTimer?.cancel(this._startupSeq);
      this._startupSeq = null;
    });
    this._cleanup('cancel animation timer', () => {
      if (this._animSeq) this._hiTimer?.cancel(this._animSeq);
      this._animSeq = null;
    });

    this._hiding = false;
    this._visible = false;
    this._cleanup('remove transitions', () =>
      this.mainContainer?.remove_all_transitions(),
    );
    this._cleanup('disconnect events', () => this._remove_events());
    this._cleanup('release overview search UI', () => this._release_ui());
    this._cleanup('restore compositor unredirect', () =>
      this._restoreUnredirect(),
    );

    this._cleanup('disconnect overview signals', () =>
      Main.overview.disconnectObject(this),
    );
    this._cleanup('disconnect app signals', () =>
      Shell.AppSystem.get_default().disconnectObject(this),
    );
    this._cleanup('disconnect display signals', () =>
      global.display.disconnectObject(this),
    );

    this._cleanup('remove panel indicator', () => {
      const indicator = this._indicator;
      this._indicator = null;
      indicator?.disconnectObject(this);
      indicator?.get_parent()?.remove_child(indicator);
    });

    this._cleanup('unload styles', () => {
      this._style?.unloadAll();
      this._style = null;
    });

    this._cleanup('disconnect settings', () =>
      this._settingsKeys?.disconnectSettings(),
    );
    this._settings = null;

    this._cleanup('disconnect desktop settings', () =>
      this._desktopSettings?.disconnectObject(this),
    );
    this._desktopSettings = null;

    this._cleanup('disable primary shortcut', () => {
      this.accel?.disable();
      this.accel = null;
    });
    this._cleanup('disable secondary shortcut', () => {
      this.accel2?.disable();
      this.accel2 = null;
    });

    this._cleanup('remove search providers', () => this._removeProviders());
    this._providers = null;

    this._cleanup('remove background actor', () => {
      const background = this._background;
      this._background = null;
      background?.get_parent()?.remove_child(background);
    });

    this._cleanup('restore extension state', () =>
      this._restorePatchedState(
        this._extensionState,
        'failed to restore extension state',
      ),
    );
    this._extensionState = null;

    this._cleanup('remove main container', () => {
      if (this.mainContainer)
        Main.layoutManager.removeChrome(this.mainContainer);
      this.mainContainer = null;
    });
    this.container = null;

    this._cleanup('shutdown hi-res timer', () => this._hiTimer?.shutdown());
    this._cleanup('shutdown lo-res timer', () => this._loTimer?.shutdown());
    this._hiTimer = null;
    this._loTimer = null;
  }

  _cleanup(operation, callback) {
    try {
      callback();
    } catch (err) {
      logError(err, `Search Light: failed to ${operation}`);
    }
  }

  _createIndicator() {
    if (this._indicator) return;

    if (!Main.panel || !Main.panel._rightBox) {
      log('Search Light: panel or _rightBox not available');
      return;
    }

    this._indicator = new St.Button({
      style_class: 'panel-status-indicators-box',
    });
    let icon = new St.Icon({
      style_class: 'panel-status-indicator-icon',
      gicon: new Gio.ThemedIcon({ name: 'search-symbolic' }),
    });
    icon.style = 'margin-top: 6px !important; margin-bottom: 6px !important;';
    this._indicator.set_child(icon);
    this._indicator.connectObject(
      'button-press-event',
      this._toggle_search_light.bind(this),
      this,
    );
    try {
      Main.panel._rightBox.insert_child_at_index(this._indicator, 0);
      this._indicator.visible = this.show_panel_icon;
    } catch (err) {
      logError(err);
    }
  }

  _createEffect(idx) {
    let effect = null;
    switch (idx) {
      case 1: {
        effect = new TintEffect({
          name: 'color',
          color: this.window_effect_color,
        });
        effect.preload(this.path);
        break;
      }
      case 2: {
        effect = new MonochromeEffect({
          name: 'color',
          color: this.window_effect_color,
        });
        effect.preload(this.path);
        break;
      }
      case 3: {
        effect = new BlurEffect({
          name: 'color',
          color: this.window_effect_color,
        });
        effect.preload(this.path);
        break;
      }
    }
    return effect;
  }

  _updateBlurredBackground() {
    this.desktop_background = this._desktopSettings.get_string('picture-uri');
    
    let uuid = GLib.get_user_name();
    this.desktop_background_blurred = `/tmp/searchlight-${uuid}-bg-blurred.jpg`;

    if (this.blur_background) {
      //   let color = this.background_color || [0, 0, 0, 0.5];
      //   let bg = this._desktopSettings.get_string('picture-uri');
      //   let a = Math.floor(100 - color[3] * 100);
      //   let rgb = this._style.hex(color);
      // 	 let cmd = `convert -scale 10% -blur 0x2.5 -resize 200% -fill "${rgb}" -tint ${a} "${bg}" ${this.desktop_background_blurred}`;
      let cmd = `convert -scale 10% -blur 0x2.5 -resize 200% "${this.desktop_background}" ${this.desktop_background_blurred}`;
      console.log(cmd);
      trySpawnCommandLine(cmd);
    }
  }

  _updateWindowEffect() {
    // this.window_effect = 2;
    // this.window_effect_color = [1, 0, 0, 0.5];
    this.container.remove_effect_by_name('window-effect');
    let effect = this._createEffect(this.window_effect);
    if (effect) {
      this.container.add_effect_with_name('window-effect', effect);
    }
    this.windowEffect = effect;
  }

  _updatePanelIcon(disable) {}

  _updateProviders() {
    this._removeProviders();
    this._providers = [];

    let _search = Main.overview.searchController;
    if (!_search) return;

    // add providers here

    if (_search.addProvider) {
      this._providers.forEach((p) => {
        _search.addProvider(p);
      });
    }
  }

  _removeProviders() {
    if (!this._providers) {
      return;
    }

    let _search = Main.overview.searchController;
    if (!_search) return;

    if (_search.removeProvider) {
      this._providers.forEach((p) => {
        _search.removeProvider(p);
      });
    }

    this._providers = null;
  }

  _setupBackground() {
    if (this._background && this._background.get_parent()) {
      this._background.get_parent().remove_child(this._background);
    }

    // blurred background image
    // this._bgActor = new Meta.BackgroundActor();
    // let bgSource = Main.layoutManager._backgroundGroup.get_child_at_index(0);
    // this._bgActor.set_content(bgSource.get_content());
    // this._blurEffect = new Shell.BlurEffect({
    //   name: 'blur',
    //   brightness: this.blur_brightness,
    //   sigma: this.blur_sigma,
    //   mode: Shell.BlurMode.ACTOR,
    // });

    if (!this._blurEffect) {
      this._blurEffect = this._createEffect(1);
    }

    let background = new St.Widget({
      name: 'searchLightBlurredBackground',
      layout_manager: new Clutter.BinLayout(),
      x: 0,
      y: 0,
      width: 20,
      height: 20,
    });

    // let image = new St.Widget({
    //   name: 'searchLightBlurredBackgroundImage',
    //   x: 0,
    //   y: 0,
    //   width: 20,
    //   height: 20,
    //   effect: this._blurEffect,
    // });

    // image.add_child(this._bgActor);
    // background.add_child(image);
    // this._bgActor.clip_to_allocation = true;
    // this._bgActor.offscreen_redirect = Clutter.OffscreenRedirect.ALWAYS;

    this.mainContainer.insert_child_below(background, this.container);
    this._background = background;
    this._background.opacity = 0;
    this._background.visible = false;
  }

  show() {
    if (Main.overview.visible) return;

    this._cancelDeferredHide();
    this._animationGeneration++;
    this._hiding = false;
    if (this.mainContainer) {
      this.mainContainer.remove_all_transitions();
    }
    if (this._animSeq) {
      this._hiTimer.cancel(this._animSeq);
      this._animSeq = null;
    }
    if (!this._acquire_ui()) return;

    try {
      if (this._bgActor) {
        let bgSource =
          Main.layoutManager._backgroundGroup.get_child_at_index(0);
        this._bgActor.set_content(bgSource.get_content());
      }

      this._updateCss();
      this._layout();

      this._disableUnredirect();

      this.mainContainer.show();
      this.container.show();
      this._add_events();

      // fixes the background size relative to text - after adjusting font size
      this._animSeq = this._hiTimer.runOnce(() => {
        this._animSeq = null;
        try {
          this._layout();
          // animate after adjust so width+height are correct
          if (this._useAnimations) {
            this.mainContainer.opacity = 0;
            this.mainContainer.scale_x = 0.9;
            this.mainContainer.scale_y = 0.9;
            this.mainContainer.translation_x = (this.width * 0.1) / 2;
            this.mainContainer.translation_y = (this.height * 0.1) / 2;
            this.mainContainer.ease({
              opacity: 255,
              scale_x: 1.0,
              scale_y: 1.0,
              translation_x: 0,
              translation_y: 0,
              duration: this._animationSpeed,
              mode: Clutter.AnimationMode.EASE_OUT,
            });
          } else {
            this.mainContainer.scale_x = 1.0;
            this.mainContainer.scale_y = 1.0;
            this.mainContainer.opacity = 255;
          }
        } catch (err) {
          this._rollbackShow(err);
        }
      }, 100);
    } catch (err) {
      this._rollbackShow(err);
    }
  }

  _rollbackShow(err) {
    logError(err, 'Search Light: failed to show search UI');
    this._animationGeneration++;
    this._visible = false;
    this._hiding = false;
    if (this._animSeq) {
      this._cleanup('cancel failed show timer', () =>
        this._hiTimer?.cancel(this._animSeq),
      );
      this._animSeq = null;
    }
    this._cleanup('remove failed show transitions', () =>
      this.mainContainer?.remove_all_transitions(),
    );
    this._cleanup('disconnect failed show events', () => this._remove_events());
    this._cleanup('release failed show UI', () => this._release_ui());
    this._cleanup('hide failed show container', () =>
      this.mainContainer?.hide(),
    );
    this._cleanup('restore failed show unredirect', () =>
      this._restoreUnredirect(),
    );
  }

  hide() {
    if (this._isDraggingIcon()) {
      return;
    }

    this._cancelDeferredHide();
    const animationGeneration = ++this._animationGeneration;
    if (this._startupSeq) {
      this._hiTimer.cancel(this._startupSeq);
      this._startupSeq = null;
    }
    this._hiTimer.cancel(this._animSeq);
    this._animSeq = null;
    this._visible = false;
    this._remove_events();
    this._release_ui();

    if (this._useAnimations) {
      this._hiding = true;
      this.mainContainer.ease({
        opacity: 0,
        scale_x: 0.9,
        scale_y: 0.9,
        translation_x: (this.width * 0.1) / 2,
        translation_y: (this.height * 0.1) / 2,
        duration: this._animationSpeed,
        mode: Clutter.AnimationMode.EASE_OUT,
        onComplete: () => {
          if (
            !this._hiding ||
            animationGeneration !== this._animationGeneration
          )
            return;
          this._hiding = false;
          this.mainContainer.hide();
          this._restoreUnredirect();
        },
      });
    } else {
      this._hiding = false;
      this.mainContainer.opacity = 0;
      this.mainContainer.hide();
      this._restoreUnredirect();
    }
    // this._hidePopups();
  }

  _isDraggingIcon() {
    // cancel all drag
    let result = false;
    try {
      if (this._searchResults) {
        let grid =
          this._searchResults._content.first_child.first_child.child.child;
        if (grid.style_class == 'grid-search-results') {
          grid.get_children().forEach((c) => {
            // console.log(`${c._name} ${c._draggable._dragState}`);
            if (
              c._draggable &&
              c._draggable._dragState == 1 /* DragState.DRAGGING */
            ) {
              result = true;
            }
          });
        }
      }
    } catch (err) {
      console.log(err);
    }
    return result;
  }

  _layout() {
    this._queryDisplay();
    if (!this.monitor) return;

    // container size
    this.width =
      600 + ((this.sw * this.scaleFactor) / 2) * (this.scale_width || 0);
    this.height =
      400 + ((this.sh * this.scaleFactor) / 2) * (this.scale_height || 0);

    // initial height
    let font_size = 14;
    if (this.font_size) {
      font_size = this.font_size_options[this.font_size];
    }
    if (this.entry_font_size) {
      font_size = this.entry_font_size_options[this.entry_font_size];
    }

    // let padding = {
    //   14: 14 * 2.5,
    //   16: 16 * 2.4,
    //   18: 18 * 2.2,
    //   20: 20 * 2.0,
    //   22: 22 * 1.8,
    //   24: 24 * 1.6,
    // };
    // this.initial_height = padding[font_size] * this.scaleFactor;
    // this.initial_height += font_size * 2 * this.scaleFactor;
    // console.log(`${this.initial_height} ${this._entry.height}`);

    this.initial_height = (this._entry?.height ?? 0) + 4 * this.scaleFactor;

    // position
    let x = this.monitor.x + this.sw / 2 - this.width / 2;
    let y = this.monitor.y + this.sh / 2 - this.height / 2;
    this._visible = true;

    this.container.set_size(this.width, this.initial_height);
    this.mainContainer.set_size(this.width, this.initial_height);
    this.mainContainer.set_position(x, y);

    // background
    if (this._background) {
      if (this._bgActor) {
        this._bgActor.set_position(this.monitor.x - x, this.monitor.y - y);
        this._bgActor.set_size(this.monitor.width, this.monitor.height);
        this._bgActor
          .get_parent()
          .set_size(this.monitor.width, this.monitor.height);
      }
      let padding = 0; //this.border_thickness || 0;
      this._background.set_position(padding, padding);
      this._background.set_size(
        this.monitor.width - padding * 2,
        this.monitor.height - padding * 2,
      );
    }
  }

  _updateShortcut(disable) {
    this.accel.unlisten();

    let shortcut = '';
    try {
      shortcut = (this.shortcut_search || []).join('');
    } catch (err) {
      //
    }
    if (shortcut == '') {
      shortcut = '<Control><Super>Space';
    }

    if (!disable) {
      this.accel.listenFor(shortcut, this._toggle_search_light.bind(this));
    }
  }

  _updateShortcut2(disable) {
    this.accel2.unlisten();

    let shortcut = '';
    try {
      shortcut = (this.secondary_shortcut_search || []).join('');
    } catch (err) {
      //
    }
    if (shortcut == '') {
      shortcut = '<Control><Super>Space';
    }

    if (!disable) {
      this.accel2.listenFor(shortcut, this._toggle_search_light.bind(this));
    }
  }

  _queryDisplay() {
    let idx = this.preferred_monitor || 0;
    if (idx == 0) {
      idx = Main.layoutManager.primaryIndex;
    } else if (idx == Main.layoutManager.primaryIndex) {
      idx = 0;
    }
    this.monitor =
      Main.layoutManager.monitors[idx] || Main.layoutManager.primaryMonitor;

    if (this.popup_at_cursor_monitor) {
      let pointer = global.get_pointer();
      Main.layoutManager.monitors.forEach((m) => {
        if (
          pointer[0] >= m.x &&
          pointer[0] <= m.x + m.width &&
          pointer[1] >= m.y &&
          pointer[1] <= m.y + m.height
        ) {
          this.monitor = m;
        }
      });
    }

    this.sw = this.monitor.width;
    this.sh = this.monitor.height;

    if (this._last_monitor_count != Main.layoutManager.monitors.length) {
      this._settings.set_int(
        'monitor-count',
        Main.layoutManager.monitors.length,
      );
      this._last_monitor_count = Main.layoutManager.monitors.length;
    }
  }

  _acquire_ui() {
    if (this._entry) return true;

    const entry = Main.overview.searchEntry;
    const search = Main.overview.searchController;
    if (!entry || !search) {
      log('Search Light: searchEntry or searchController not available');
      return false;
    }

    const searchResults = search._searchResults;
    const entryParent = entry.get_parent();
    const searchParent = search.get_parent();
    const text = search._text;
    if (!searchResults || !entryParent || !searchParent || !text) {
      log('Search Light: incomplete overview search UI');
      return false;
    }

    this._queryDisplay();
    this.scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    this._entry = entry;
    this._entryParent = entryParent;
    this._search = search;
    this._searchParent = searchParent;
    this._searchResults = searchResults;
    this._uiState = new PropertyPatchSet();

    const originalToggle = Main.overview.toggle;
    const originalHide = Main.overview.hide;
    const originalActivateDefault = searchResults.activateDefault;
    try {
      this._uiState.patch(Main.overview, 'toggle', () => {
        this.hide();
        originalToggle?.call(Main.overview);
      });
      this._uiState.patch(Main.overview, 'hide', () => {
        this.hide();
        originalHide?.call(Main.overview);
      });
      this._uiState.patch(searchResults, 'activateDefault', () => {
        if (this.mainContainer) this.mainContainer.opacity = 0;
        originalActivateDefault.call(searchResults);
      });
      this._uiState.patch(search, '_searchCancelled', () => {});

      entry.add_style_class_name('slc');
      search.hide();
      entryParent.remove_child(entry);
      this.container.add_child(entry);
      searchParent.remove_child(search);
      this.container.add_child(search);

      this._textChangedEventId = text.connect('text-changed', () => {
        if (this._search !== search || !this.container) return;
        this.container.set_size(this.width, this.height);
        this.mainContainer.set_size(this.width, this.height);
        if (this._corners) {
          this._corners[2].y = this.height - this._corners[1].height;
          this._corners[3].y = this.height - this._corners[1].height;
          this._edges[3].y = this.height - 2;
        }
        search.show();
      });

      text.get_parent()?.grab_key_focus();
      return true;
    } catch (err) {
      logError(err, 'Search Light: failed to acquire overview search UI');
      this._release_ui();
      return false;
    }
  }

  _release_ui() {
    if (this._releasingUi) return;

    this._releasingUi = true;
    try {
      this._releaseUiInternal();
    } finally {
      this._releasingUi = false;
    }
  }

  _releaseUiInternal() {
    const entry = this._entry;
    const search = this._search;
    const entryParent = this._entryParent;
    const searchParent = this._searchParent;

    this._cleanup('disconnect search text', () => {
      const text = search?._text;
      if (this._textChangedEventId && text)
        text.disconnect(this._textChangedEventId);
    });
    this._textChangedEventId = null;

    this._restorePatchedState(this._uiState, 'failed to restore search UI');
    this._uiState = null;

    if (search) {
      this._cleanup('remove search providers', () => this._removeProviders());
      this._cleanup('hide native search', () => search.hide());
    }
    this._restoreActor(entry, entryParent);
    this._restoreActor(search, searchParent);
    this._cleanup('restore search entry style', () =>
      entry?.remove_style_class_name('slc'),
    );

    this._entry = null;
    this._entryParent = null;
    this._search = null;
    this._searchParent = null;
    this._searchResults = null;
  }

  _restorePatchedState(state, message) {
    for (const err of state?.restore() ?? []) {
      logError(err, `Search Light: ${message}`);
    }
  }

  _restoreActor(actor, originalParent) {
    for (const err of restoreActorBestEffort(
      actor,
      originalParent,
      this.container,
    )) {
      logError(err, 'Search Light: failed to restore overview actor');
    }
  }

  _disableUnredirect() {
    if (this._unredirectDisabled) return;
    global.compositor.disable_unredirect();
    this._unredirectDisabled = true;
  }

  _restoreUnredirect() {
    if (!this._unredirectDisabled) return;
    global.compositor.enable_unredirect();
    this._unredirectDisabled = false;
  }

  _updateCss(disable) {
    let bg = this.background_color || [0, 0, 0, 0.5];
    if (this.text_color && this.text_color[3] > 0) {
      this.container.remove_style_class_name('light');
    } else {
      if (0.3 * bg[0] + 0.59 * bg[1] + 0.11 * bg[2] < 0.5) {
        this.container.remove_style_class_name('light');
      } else {
        this.container.add_style_class_name('light');
      }
    }

    this._background.remove_effect_by_name('blur');
    if (this._blurEffect && this.blur_background) {
      this._background.add_effect_with_name('blur', this._blurEffect);
      this._blurEffect.color = bg;
    }

    this._background.visible = true;
    this._background.opacity = 200;

    let styles = [];
    {
      let ss = [];

      if (!this.blur_background) {
        let clr = this._style.rgba(this.background_color);
        ss.push(`\n  background: rgba(${clr});`);
      }

      if (
        this.border_thickness
        // && !this.blur_background
      ) {
        let clr = this._style.rgba(this.border_color);
        ss.push(`\n  border: ${this.border_thickness}px solid rgba(${clr});`);
      }

      styles.push(`#searchLight {${ss.join(' ')}}`);
      styles.push(`#searchLightBlurredBackground {${ss.join(' ')}}`);
    }

    // ss.push(`\n background-image: url("${bg}");`);
    if (
      this.blur_background &&
      this.desktop_background_blurred &&
      this.monitor
    ) {
      let sw = this.monitor.width;
      let sh = this.monitor.height;
      let ss = [];
      // ss.push(`\n background-image: url("${BLURRED_BG_PATH}");`);
      ss.push(
        `\n background-image: url("${this.desktop_background_blurred}");`,
      );
      ss.push(`\n background-size: ${sw}px ${sh}px;`);
      ss.push(`\n background-position: top center;`);
      // ss.push(`\n border: 2px solid red;`);
      this._background.style = ss.join(' ');

      // styles.push(`#searchLightBlurredBackground {${ss.join(' ')}}`);
      // styles.push(`#searchLight {${ss.join(' ')}}`);
    } else {
      this._background.style = '';
    }

    {
      if (this.border_radius !== null) {
        let rads = [0, 16, 18, 20, 22, 24, 28, 32];
        let r = rads[Math.floor(this.border_radius)];
        if (r) {
          let st = `StBoxLayout.search-section-content { border-radius: ${r}px !important; }`;
          st = '#searchLightBlurredBackgroundImage,\n' + st; // has no effect
          st = '#searchLightBlurredBackground,\n' + st; // has no effect
          st = '#searchLightBox,\n' + st;
          st = '#searchLight,\n' + st;
          styles.push(st);
        }
      }
    }

    if (this.font_size !== null) {
      let f = this.font_size_options[this.font_size];
      if (f) {
        styles.push(`#searchLightBox * { font-size: ${f}pt !important; }`);
      }
      f = this.entry_font_size_options[this.entry_font_size];
      if (f) {
        styles.push(
          `#searchLightBox > StEntry, #searchLightBox > StEntry:focus { font-size: ${f}pt !important; }`,
        );
      }
    }

    let clr = this._style.rgba(this.text_color);
    if ((this.text_color || [1, 1, 1, 1])[3] > 0) {
      styles.push(`#searchLightBox * { color: rgba(${clr}) !important }`);
    } else {
      styles.push('/* empty */');
    }

    // icon color
    {
      let ss = [];
      {
        let clr = this._style.rgba(this.panel_icon_color);
        if (this.panel_icon_color[3] > 0) {
          ss.push(`\n  color: rgba(${clr}) !important;`);
        }
      }
      styles.push(`.panel-status-indicator-icon {${ss.join(' ')}}`);
    }

    // console.log(styles);
    this._style.build('custom-search-light', styles);
  }

  _toggle_search_light() {
    if (this._inOverview || this._toggling) return;
    this._toggling = true;
    try {
      if (!this._visible) {
        this.show();
        if (this._entry) {
          global.stage.set_key_focus(this._entry);
        }
      } else {
        this.hide();
      }
    } finally {
      this._toggling = false;
    }
  }

  _add_events() {
    this._remove_events();
    const events = new SignalConnectionSet();
    this._events = events;
    try {
      events.connectAll([
        [
          global.stage,
          'notify::key-focus',
          this._onKeyFocusChanged.bind(this),
        ],
        [global.stage, 'key-press-event', this._onKeyPressed.bind(this)],
        [
          global.display,
          'notify::focus-window',
          this._onFocusWindow.bind(this),
        ],
        [
          global.display,
          'in-fullscreen-changed',
          this._onFullScreen.bind(this),
        ],
      ]);
    } catch (err) {
      if (this._events === events) this._events = null;
      throw err;
    }
  }

  _remove_events() {
    const events = this._events;
    this._events = null;
    for (const err of events?.disconnectAll() ?? []) {
      logError(err, 'Search Light: failed to disconnect event');
    }
  }

  _onOverviewShowing() {
    this._inOverview = true;
  }

  _onOverviewHidden() {
    this._inOverview = false;
  }

  _onAppStateChanged(st) {
    this._lastAppState = st;
    if (this._visible) {
      this.mainContainer.opacity = 0;
    }
  }

  _hidePopups() {
    let popup = this._lastPopup;
    this._lastPopup = null;
    try {
      if (!popup.close && popup._getTopMenu()) {
        popup = popup._getTopMenu();
      }

      // elaborate way of hiding the popup
      popup.opacity = 0;
      if (this._startupSeq) {
        this._hiTimer.cancel(this._startupSeq);
        this._startupSeq = null;
      }
      this._startupSeq = this._hiTimer.runSequence([
        {
          func: () => {
            popup.opacity = 0;
          },
          delay: 0,
        },
        {
          func: () => {
            popup._delegate.close(false);
          },
          delay: 250,
        },
      ]);
    } catch (err) {
      console.log(err);
    }
  }

  _onFocusWindow(w, e) {}

  _cancelDeferredHide() {
    this._focusGeneration = (this._focusGeneration ?? 0) + 1;
    if (!this._deferredHideId) return;

    GLib.source_remove(this._deferredHideId);
    this._deferredHideId = null;
    this._deferredHideRequiresFocusOutside = false;
  }

  _hasSearchFocus() {
    const focus = global.stage.get_key_focus();
    return Boolean(
      focus &&
        (this._entry?.contains(focus) || this._searchResults?.contains(focus)),
    );
  }

  _scheduleHide(requireFocusOutside = false) {
    if (this._disabled) return;
    if (this._deferredHideId) {
      if (this._deferredHideRequiresFocusOutside && !requireFocusOutside) {
        this._cancelDeferredHide();
      } else {
        return;
      }
    }

    const generation = this._focusGeneration;
    this._deferredHideRequiresFocusOutside = requireFocusOutside;
    this._deferredHideId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this._deferredHideId = null;
      this._deferredHideRequiresFocusOutside = false;
      if (
        this._disabled ||
        generation !== this._focusGeneration ||
        (requireFocusOutside && this._hasSearchFocus())
      ) {
        return GLib.SOURCE_REMOVE;
      }

      this.hide();
      return GLib.SOURCE_REMOVE;
    });
  }

  _onKeyFocusChanged(previous) {
    if (!this._entry || this._toggling) return;
    let focus = global.stage.get_key_focus();
    const appearFocused = this._hasSearchFocus();

    if (!appearFocused) {
      // popups are not handled well.. hide immediately
      if (
        focus &&
        focus.style_class &&
        focus.style_class.includes('popup-menu')
      ) {
        this._lastPopup = focus;
        this._hidePopups();
      }

      this._scheduleHide(true);
    } else {
      this._cancelDeferredHide();
    }

    // hide window immediately when activated
    if (focus && focus.activate) {
      if (!focus._activate) {
        focus._activate = focus.activate;
        focus.activate = () => {
          this.mainContainer.opacity = 0;
          focus._activate();
        };
      }
    }
  }

  _onKeyPressed(obj, evt) {
    if (!this._entry || this._toggling) return;
    let focus = global.stage.get_key_focus();
    if (!focus || !this._entry.contains(focus)) {
      if (evt.get_key_symbol() === Clutter.KEY_Escape) {
        this._scheduleHide();
        return Clutter.EVENT_STOP;
      }
      this._search?._text?.get_parent()?.grab_key_focus();
    }

    return Clutter.EVENT_STOP;
  }

  _onFullScreen() {
    if (!this._toggling) {
      this._scheduleHide();
    }
  }
}
