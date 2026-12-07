const gifDialog = require("giftologic/dialog");

let dialog = null;

function open() {
	if (dialog == null) dialog = gifDialog.createDialog();
	dialog.show();
}

Events.on(ClientLoadEvent, () => {
	Vars.ui.menufrag.addButton("GifToLogic", Icon.image, () => open());
	Vars.ui.schematics.buttons.button("GifToLogic", Icon.image, () => open());
});
