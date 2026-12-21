# make gen        generate Slopify.xcodeproj (XcodeGen)
# make build      simulator build
# make test       unit tests on a simulator
# make uitest     every UI test against a fixture server it starts and stops (tools/uitest-server.sh;
#                 needs node and ffmpeg). UITEST_PORT (default 18765), ONLY=SlopifyUITests/<Suite>,
#                 UITEST_SHOTS=<folder> for a screenshot of every step
# SIM=<udid> picks the simulator (default: the newest iPhone).
# make install    signed Release on a USB/Wi-Fi paired iPhone
#                 (DEVELOPMENT_TEAM=<id> once; it is kept in the git-ignored Local.xcconfig)
# make install-all  the same on every paired iPhone, over Wi-Fi; phones that are away or
#                 asleep are retried for HOURS (default 24), so run it and walk away
# DD=<dir> picks the derived-data dir, so parallel builds do not collide.
DEVELOPER_DIR ?= /Applications/Xcode.app/Contents/Developer
export DEVELOPER_DIR
XCRUN = DEVELOPER_DIR=$(DEVELOPER_DIR) xcrun
DD ?= build/dd
SIM ?= $(shell $(XCRUN) simctl list devices available -j | python3 -c 'import json,sys;d=json.load(sys.stdin)["devices"];print(next(x["udid"] for k in sorted(d,reverse=True) if "iOS" in k for x in d[k] if x["name"].startswith("iPhone")))')
DEVICE ?= $(shell $(XCRUN) devicectl list devices 2>/dev/null | awk '/available \(paired\)/ && /physical/ {for(i=1;i<=NF;i++) if ($$i ~ /^[0-9A-F]{8}-[0-9A-F]{16}$$/) print $$i; exit}')
XB = xcodebuild -project Slopify.xcodeproj -scheme Slopify -derivedDataPath $(DD) -quiet

Local.xcconfig:
	@echo "DEVELOPMENT_TEAM = $(DEVELOPMENT_TEAM)" > $@

gen: Local.xcconfig
	@xcodegen generate --quiet

build: gen
	$(XB) -destination 'id=$(SIM)' build

test: gen
	$(XB) -destination 'id=$(SIM)' test $(if $(ONLY),-only-testing:$(ONLY))

UITEST_PORT ?= 18765
UITEST_WORK ?= $(abspath $(DD))/uitest-server
export UITEST_PASSWORD ?= uitest-password-1
export UITEST_USER2 ?= robin
export UITEST_PASSWORD2 ?= uitest-password-2
uitest: gen
	@mkdir -p $(DD)
	@# Through a file, not $$(...): the server it starts keeps the capture open and $$(...) never returns.
	@tools/uitest-server.sh $(UITEST_PORT) $(UITEST_WORK) > $(DD)/uitest-url
	@status=0; \
	TEST_RUNNER_SLOPIFY_UITEST_SERVER=$$(cat $(DD)/uitest-url) TEST_RUNNER_SLOPIFY_UITEST_PASSWORD=$(UITEST_PASSWORD) \
	TEST_RUNNER_SLOPIFY_UITEST_USER2=$(UITEST_USER2) TEST_RUNNER_SLOPIFY_UITEST_PASSWORD2=$(UITEST_PASSWORD2) \
	TEST_RUNNER_SLOPIFY_UITEST_SHOTS=$(UITEST_SHOTS) \
	$(XB) -destination 'id=$(SIM)' -parallel-testing-enabled NO test -only-testing:$(or $(ONLY),SlopifyUITests) || status=$$?; \
	tools/uitest-server.sh stop $(UITEST_WORK); exit $$status

install: gen
	@grep -q 'DEVELOPMENT_TEAM = .\+' Local.xcconfig || { echo "set DEVELOPMENT_TEAM=<team id> (once)"; exit 1; }
	$(XB) -configuration Release -destination 'id=$(DEVICE)' -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
	$(XCRUN) devicectl device install app --device $(DEVICE) $(DD)/Build/Products/Release-iphoneos/Slopify.app

install-all: gen
	@grep -q 'DEVELOPMENT_TEAM = .\+' Local.xcconfig || { echo "set DEVELOPMENT_TEAM=<team id> (once)"; exit 1; }
	$(XB) -configuration Release -destination 'generic/platform=iOS' -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
	tools/install-all.sh $(DD)/Build/Products/Release-iphoneos/Slopify.app $(HOURS)

.PHONY: gen build test uitest install install-all
