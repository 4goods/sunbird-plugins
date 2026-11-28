 // @description Silent Typing (with toggling)
 // @version 1.5.0
 // @author mantikafasi, 4goods
 // @permissions discord

"use strict";

(() => {
  let enabled = true;
  let removeButton;

  phoenix.discord.onRequest(
    {
      method: "POST",
      pathPrefix: "/channels/",
      pathSuffix: "/typing"
    },
    () => enabled ? false : undefined
  );

  removeButton = phoenix.ui.addHeaderButton({
    icon: "res://ic_mana_panel_open",
    label: "Silent Typing ON",

    onPress() {
      enabled = !enabled;

      removeButton.update({
        icon: enabled
          ? "res://ic_mana_panel_open"
          : "res://ic_mana_panel_closed",
        label: enabled ? "Silent Typing ON" : "Silent Typing OFF"
      });

      phoenix.ui.toast(
        enabled ? "Silent Typing ON" : "Silent Typing OFF"
      );
    }
  });
})();
