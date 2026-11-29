cask "hue-manager" do
  version "2026.11.10-4dc258e"
  sha256 "cf674ff4b80e1c030fe40c93476d1b92c6d43457ba704052447abd9f2aa8212e"

  url "https://github.com/CommanderTvis/hue-manager/releases/download/nightly/hue-manager.dmg"
  name "Hue Manager"
  desc "Legacy Philips Hue lamp management desktop application"
  homepage "https://github.com/CommanderTvis/hue-manager"

  deprecate! date: "2026-11-29", because: :discontinued

  caveats <<~EOS
    This desktop app is legacy and no longer updated. Open your Hue Manager server in a
    browser and install it as a web app instead.
  EOS

  depends_on macos: :ventura

  app "Hue Manager.app"

  zap trash: [
    "~/Library/Preferences/io.github.commandertvis.huemanager.plist",
    "~/Library/Application Support/io.github.commandertvis.huemanager",
  ]
end
