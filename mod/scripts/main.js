const gifDialog = require("giftologic/dialog");

let dialog = null;

function open() {
	if (dialog == null) dialog = gifDialog.createDialog();
	dialog.show();
}

Events.on(ClientLoadEvent, () => {
	Vars.ui.menufrag.addButton(gifDialog.UI_NAME, Icon.image, () => open());
	Vars.ui.schematics.buttons.button(gifDialog.UI_NAME, Icon.image, () => open());
});
