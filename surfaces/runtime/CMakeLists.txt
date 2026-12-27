cmake_minimum_required(VERSION 3.21)
project(RupertSurface VERSION 0.1 LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
find_package(Qt6 6.5 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Test Network)
qt_standard_project_setup()
# The contracts' limits and patterns, generated from protocol/schemas (tools/codegen/generate.py).
# A build from an archive of runtime/ alone must also carry this one file.
set(RUPERT_PROTOCOL_GENERATED "${CMAKE_CURRENT_SOURCE_DIR}/../protocol/schemas/generated" CACHE PATH
    "Directory holding the generated protocol_limits.h")
if(NOT EXISTS "${RUPERT_PROTOCOL_GENERATED}/protocol_limits.h")
    message(FATAL_ERROR "protocol_limits.h not found in ${RUPERT_PROTOCOL_GENERATED}: build from the repository, "
                        "or archive protocol/schemas/generated/protocol_limits.h with runtime/")
endif()
add_library(surface-core model.cpp transport.cpp capabilities.cpp capabilities.h comms.cpp comms.h household.cpp household.h unit_manifest.cpp unit_manifest.h)
target_link_libraries(surface-core PUBLIC Qt6::Core Qt6::Network)
target_include_directories(surface-core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR} ${RUPERT_PROTOCOL_GENERATED})
qt_add_executable(rupert-surface main.cpp brightness.h window_state.h battery.h doorbell_alert.h doorbell_call_sound.h title_thumbs.h tv_hold.h screen_wake.h speaker.h voice_note.h message_alert.h photo_camera.h appearance.h)
target_link_libraries(rupert-surface PRIVATE surface-core Qt6::Gui Qt6::Qml Qt6::Quick Qt6::QuickControls2)
# Bundled interface: the shell, shared presenters, surface packs and their fonts and images.
# Only what is listed here can be shown. Simulator fixtures are never part of this list.
set(SURFACE_UI_FILES
    Main.qml
    presenters/BatteryPresenter.qml presenters/RoomNames.qml
    presenters/Capabilities.qml presenters/ClockPresenter.qml presenters/ConnectionPresenter.qml
    presenters/GroupPresenter.qml presenters/LightPresenter.qml presenters/PowerPresenter.qml
    presenters/ScenePresenter.qml presenters/TvPresenter.qml presenters/WakePresenter.qml
    presenters/RoomLightsPresenter.qml presenters/DoorbellPresenter.qml presenters/TvTextPresenter.qml
    presenters/TvTitlesPresenter.qml presenters/TvHoldPresenter.qml presenters/WeatherPresenter.qml presenters/RecipesPresenter.qml
    surfaces/legacy/Surface.qml
    surfaces/legacy/manifest.json surfaces/twolamps/manifest.json surfaces/seasonal/manifest.json surfaces/manylights/manifest.json
    surfaces/bedroom/manifest.json surfaces/bedroom/Surface.qml surfaces/familyroom/manifest.json surfaces/familyroom/Surface.qml
    surfaces/kitchen/manifest.json surfaces/kitchen/Surface.qml
    surfaces/twolamps/qmldir surfaces/twolamps/Tokens.qml surfaces/twolamps/Surface.qml
    surfaces/twolamps/T.qml surfaces/twolamps/Mono.qml surfaces/twolamps/Mark.qml surfaces/twolamps/Track.qml
    surfaces/twolamps/BigTile.qml surfaces/twolamps/LampChip.qml surfaces/twolamps/LightsTab.qml
    surfaces/twolamps/IdleScreen.qml surfaces/twolamps/WakeScreen.qml
    surfaces/seasonal/qmldir surfaces/seasonal/Tokens.qml surfaces/seasonal/Surface.qml
    surfaces/seasonal/T.qml surfaces/seasonal/Mono.qml surfaces/seasonal/Mark.qml surfaces/seasonal/IdleScreen.qml
    surfaces/seasonal/Track.qml surfaces/seasonal/BigTile.qml surfaces/seasonal/LightsPage.qml
    surfaces/seasonal/RecentsPage.qml surfaces/seasonal/WakeScreen.qml
    surfaces/seasonal/assets/wake-arc.png surfaces/seasonal/assets/wake-glow.png
    surfaces/seasonal/assets/lit-lamps.png surfaces/seasonal/assets/lit-ceiling.png surfaces/seasonal/assets/tv-art-slim.png
    surfaces/seasonal/assets/dpad.png surfaces/seasonal/assets/power.png surfaces/seasonal/assets/tree.png
    surfaces/seasonal/assets/chevron-up.png surfaces/seasonal/assets/chevron-down.png
    surfaces/seasonal/assets/chevron-left.png surfaces/seasonal/assets/chevron-right.png
    surfaces/seasonal/assets/bg.png surfaces/seasonal/assets/bg-idle.png
    surfaces/seasonal/assets/tv-art.png surfaces/seasonal/assets/tv-art-idle.png
    surfaces/seasonal/assets/glow-live.png surfaces/seasonal/assets/glow-syncing.png surfaces/seasonal/assets/glow-offline.png
    surfaces/seasonal/assets/back.png surfaces/seasonal/assets/forward.png
    surfaces/seasonal/assets/play.png surfaces/seasonal/assets/pause.png surfaces/seasonal/assets/play-pause.png
    surfaces/twolamps/assets/bg.png surfaces/twolamps/assets/bg-idle.png
    surfaces/twolamps/assets/lamp-on-188.png surfaces/twolamps/assets/lamp-on-356.png
    surfaces/twolamps/assets/tile-dashed-188.png surfaces/twolamps/assets/tile-dashed-356.png
    surfaces/twolamps/assets/lamp-on-66.png surfaces/twolamps/assets/lamp-on-room.png
    surfaces/twolamps/assets/tile-dashed-66.png surfaces/twolamps/assets/tile-dashed-room.png
    surfaces/twolamps/assets/glow-lamp.png surfaces/twolamps/assets/glow-idle.png
    surfaces/twolamps/assets/glow-live.png surfaces/twolamps/assets/glow-syncing.png surfaces/twolamps/assets/glow-offline.png
    surfaces/twolamps/assets/dpad.png surfaces/twolamps/assets/power.png
    surfaces/twolamps/assets/chevron-up.png surfaces/twolamps/assets/chevron-down.png
    surfaces/twolamps/assets/chevron-left.png surfaces/twolamps/assets/chevron-right.png
    surfaces/twolamps/assets/wake-arc.png surfaces/twolamps/assets/wake-glow.png
    surfaces/twolamps/assets/tv-art-slim.png surfaces/twolamps/assets/back.png surfaces/twolamps/assets/forward.png
    surfaces/twolamps/assets/play.png surfaces/twolamps/assets/pause.png surfaces/twolamps/assets/play-pause.png
    system/frame/BaseTokens.qml system/frame/FrameText.qml system/frame/FrameMono.qml system/frame/FrameMark.qml
    system/frame/FrameSlider.qml system/frame/FrameWakeScreen.qml system/frame/WakeShield.qml
    system/frame/LinkBadge.qml system/frame/FrameNav.qml system/frame/SurfaceFrame.qml
    system/HoldArea.qml system/HoldRing.qml system/HoldOutline.qml system/GroupSaveAsk.qml system/SaveFixture.qml system/RoomSaveAsk.qml system/SaveHint.qml system/SaveSheet.qml presenters/SceneSavePresenter.qml
    system/SystemStatus.qml system/DisplaySheet.qml system/TvApps.js system/TvRemote.qml system/TvKeyboard.qml
    system/TvSearch.qml system/TvTitleSheet.qml system/TvTitleArt.qml system/TvTitleHold.qml
    system/DoorbellCard.qml system/DoorbellBanner.qml system/DoorbellCall.qml system/assets/bell.png
    system/assets/gear.png system/assets/close.png system/assets/lock.png system/assets/bolt.png
    system/assets/gear-dark.png system/assets/close-dark.png system/assets/lock-dark.png system/assets/bolt-dark.png
    system/assets/keyboard.png system/assets/keyboard-dark.png
    surfaces/manylights/qmldir surfaces/manylights/Tokens.qml surfaces/manylights/Surface.qml
    surfaces/manylights/T.qml surfaces/manylights/Mono.qml surfaces/manylights/Mark.qml
    surfaces/manylights/RecipesPage.qml surfaces/manylights/HomePage.qml surfaces/manylights/LightsPage.qml surfaces/manylights/LightRow.qml
    surfaces/manylights/SceneStrip.qml surfaces/manylights/TvStrip.qml surfaces/manylights/WeatherCard.qml surfaces/manylights/RoomWords.qml surfaces/manylights/RoomSwitch.qml
    surfaces/manylights/IdleScreen.qml surfaces/manylights/WakeScreen.qml
    surfaces/manylights/assets/glow-live.png surfaces/manylights/assets/glow-syncing.png surfaces/manylights/assets/glow-offline.png
    surfaces/manylights/assets/wake-arc.png surfaces/manylights/assets/wake-glow.png
    surfaces/manylights/assets/wx-clear-night.png surfaces/manylights/assets/wx-clear-small.png surfaces/manylights/assets/wx-clear.png
    surfaces/manylights/assets/wx-cloudy-small.png surfaces/manylights/assets/wx-cloudy.png surfaces/manylights/assets/wx-drizzle-small.png
    surfaces/manylights/assets/wx-drizzle.png surfaces/manylights/assets/wx-fog-small.png surfaces/manylights/assets/wx-fog.png
    surfaces/manylights/assets/wx-partly-cloudy-night.png surfaces/manylights/assets/wx-partly-cloudy-small.png
    surfaces/manylights/assets/wx-partly-cloudy.png surfaces/manylights/assets/wx-rain-small.png surfaces/manylights/assets/wx-rain.png
    surfaces/manylights/assets/wx-sleet-small.png surfaces/manylights/assets/wx-sleet.png surfaces/manylights/assets/wx-snow-small.png
    surfaces/manylights/assets/wx-snow.png surfaces/manylights/assets/wx-thunderstorm-small.png surfaces/manylights/assets/wx-thunderstorm.png
    surfaces/manylights/assets/wx-wind-small.png surfaces/manylights/assets/wx-wind.png
    surfaces/manylights/assets/tv-art-slim.png surfaces/manylights/assets/dpad.png surfaces/manylights/assets/power.png
    surfaces/manylights/assets/chevron-up.png surfaces/manylights/assets/chevron-down.png
    surfaces/manylights/assets/chevron-left.png surfaces/manylights/assets/chevron-right.png
    surfaces/manylights/assets/back.png surfaces/manylights/assets/forward.png
    surfaces/manylights/assets/play.png surfaces/manylights/assets/pause.png surfaces/manylights/assets/play-pause.png
    surfaces/manylights/assets/mute.png
    surfaces/manylights/assets/scene-morning.png surfaces/manylights/assets/scene-morning-on.png
    surfaces/manylights/assets/scene-cooking.png surfaces/manylights/assets/scene-cooking-on.png
    surfaces/manylights/assets/scene-dinner.png surfaces/manylights/assets/scene-dinner-on.png
    surfaces/manylights/assets/scene-evening.png surfaces/manylights/assets/scene-evening-on.png
    surfaces/manylights/assets/scene-full_on.png surfaces/manylights/assets/scene-full_on-on.png
    surfaces/manylights/assets/scene-all_off.png surfaces/manylights/assets/scene-all_off-on.png
    presenters/HousePresenter.qml presenters/HouseRoom.qml presenters/GroceriesPresenter.qml surfaces/household/AddPage.qml
    surfaces/household/Ask.qml surfaces/household/OrderPage.qml surfaces/household/OrdersPage.qml surfaces/household/SchedulePage.qml surfaces/household/ShopTabs.qml
    surfaces/household/assets/cal-accent-light.png surfaces/household/assets/cal-accent.png surfaces/household/assets/cal-text-light.png surfaces/household/assets/cal-text.png
    surfaces/household/assets/receipt-accent-light.png surfaces/household/assets/receipt-accent.png surfaces/household/assets/receipt-text-light.png surfaces/household/assets/receipt-text.png
    surfaces/household/Card.qml surfaces/household/assets/down-rose-light.png surfaces/household/assets/down-rose.png
    surfaces/household/GroceriesPage.qml surfaces/household/Head.qml surfaces/household/HomePage.qml surfaces/household/HouseKeys.qml
    surfaces/household/HousePage.qml surfaces/household/ItemSheet.qml surfaces/household/Key.qml surfaces/household/LightRow.qml
    surfaces/household/Photo.qml surfaces/household/Pic.qml surfaces/household/Price.qml surfaces/household/ProductRow.qml surfaces/household/RestScreen.qml
    surfaces/household/RoomPage.qml surfaces/household/Said.qml surfaces/household/Scenes.qml surfaces/household/Surface.qml
    surfaces/household/Switch.qml surfaces/household/T.qml surfaces/household/Tap.qml surfaces/household/Step.qml surfaces/household/Tokens.qml
    surfaces/household/TvKey.qml surfaces/household/WakeScreen.qml surfaces/household/Wordmark.qml surfaces/household/manifest.json
    surfaces/household/qmldir surfaces/household/assets/back-text-light.png surfaces/household/assets/back-text.png
    surfaces/household/assets/bag-text-light.png surfaces/household/assets/bag-text.png surfaces/household/assets/cart-accent-light.png
    surfaces/household/assets/cart-accent.png surfaces/household/assets/cart-text-light.png surfaces/household/assets/cart-text.png
    surfaces/household/assets/check-accent-light.png surfaces/household/assets/check-accent.png surfaces/household/assets/check-on-light.png
    surfaces/household/assets/check-on.png surfaces/household/assets/glow-live.png surfaces/household/assets/glow-offline.png
    surfaces/household/assets/glow-syncing.png surfaces/household/assets/house-accent-light.png surfaces/household/assets/house-accent.png
    surfaces/household/assets/house-text-light.png surfaces/household/assets/house-text.png
    surfaces/household/assets/lamp-text-light.png surfaces/household/assets/lamp-text.png
    surfaces/household/assets/list-accent-light.png surfaces/household/assets/list-accent.png surfaces/household/assets/list-text-light.png
    surfaces/household/assets/list-text.png surfaces/household/assets/minus-text-light.png surfaces/household/assets/minus-text.png
    surfaces/household/assets/next-text-light.png surfaces/household/assets/next-text.png surfaces/household/assets/plus-accent-light.png
    surfaces/household/assets/plus-accent.png surfaces/household/assets/plus-text-light.png surfaces/household/assets/plus-text.png
    surfaces/household/assets/search-accent-light.png surfaces/household/assets/search-accent.png surfaces/household/assets/tv-accent-light.png
    surfaces/household/assets/tv-accent.png surfaces/household/assets/tv-amber-light.png surfaces/household/assets/tv-amber.png
    surfaces/household/assets/tv-text-light.png surfaces/household/assets/tv-text.png surfaces/household/assets/wake-arc.png
    surfaces/household/assets/wake-glow.png
    surfaces/household/assets/lamp-amber-light.png surfaces/household/assets/lamp-amber.png surfaces/household/assets/lamp-lit-light.png surfaces/household/assets/lamp-lit.png surfaces/household/assets/tv-lit-light.png surfaces/household/assets/tv-lit.png
    presenters/CommsPresenter.qml
    fonts/dm-sans/DMSans-Variable.ttf fonts/space-mono/SpaceMono-Regular.ttf
    fonts/josefin-slab/JosefinSlab-Variable.ttf)
# A pack that not every copy of this repository has brings its own list of files (PACK_FILES in surfaces/<id>/files.cmake).
file(GLOB extra_packs CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/surfaces/*/files.cmake")
foreach(extra IN LISTS extra_packs)
    get_filename_component(folder "${extra}" DIRECTORY)
    get_filename_component(folder "${folder}" NAME)
    set(PACK_FILES)
    include("${extra}")
    list(TRANSFORM PACK_FILES PREPEND "surfaces/${folder}/")
    list(APPEND SURFACE_UI_FILES ${PACK_FILES})
endforeach()
# The pack registry: every surfaces/<id>/manifest.json in the list above registers its
# pack. Each manifest's "id" must be its folder's name, and the folder must have a Surface.qml
# in the list. Main.qml imports the generated surfaces/packs.js; nothing else lists the packs.
set(SURFACE_PACKS)
foreach(file IN LISTS SURFACE_UI_FILES)
    if(file MATCHES "^surfaces/([a-z]+)/manifest\\.json$")
        set(folder "${CMAKE_MATCH_1}")
        file(READ "${CMAKE_CURRENT_SOURCE_DIR}/${file}" manifest)
        string(JSON id ERROR_VARIABLE problem GET "${manifest}" id)
        if(problem OR NOT id STREQUAL folder)
            message(FATAL_ERROR "${file}: \"id\" must be \"${folder}\"")
        endif()
        if(NOT "surfaces/${folder}/Surface.qml" IN_LIST SURFACE_UI_FILES)
            message(FATAL_ERROR "${file}: surfaces/${folder}/Surface.qml is not bundled")
        endif()
        list(APPEND SURFACE_PACKS "${id}")
    endif()
endforeach()
list(SORT SURFACE_PACKS)
foreach(file IN LISTS SURFACE_UI_FILES)
    if(file MATCHES "^surfaces/([a-z]+)/Surface\\.qml$" AND NOT CMAKE_MATCH_1 IN_LIST SURFACE_PACKS)
        message(FATAL_ERROR "surfaces/${CMAKE_MATCH_1} has a Surface.qml but no bundled manifest.json")
    endif()
endforeach()
list(JOIN SURFACE_PACKS "\", \"" packs_quoted)
file(CONFIGURE OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/generated/surfaces/packs.js" CONTENT
"// Generated by runtime/CMakeLists.txt from the bundled surfaces/*/manifest.json. Do not edit.
.pragma library
var bundled = [\"${packs_quoted}\"]
")
set_source_files_properties("${CMAKE_CURRENT_BINARY_DIR}/generated/surfaces/packs.js" PROPERTIES QT_RESOURCE_ALIAS surfaces/packs.js)
list(APPEND SURFACE_UI_FILES "${CMAKE_CURRENT_BINARY_DIR}/generated/surfaces/packs.js")
qt_add_resources(rupert-surface ui PREFIX / FILES ${SURFACE_UI_FILES})
# The doorbell chime (sounds/generate.py). Played only by the device runtime, never by a pack.
qt_add_resources(rupert-surface sounds PREFIX / FILES sounds/doorbell-chime.wav sounds/message-chime.wav)

# Desktop simulator with QML fixtures in place of every backend object. Off by default and
# never part of a device build: the device binary above contains no fixture.
option(SURFACE_SIMULATOR "Build the fixture-backed desktop simulator" OFF)
if(SURFACE_SIMULATOR)
    set(SURFACE_FIXTURE_FILES
        simulator/FakeTransport.qml simulator/FakeBrightness.qml simulator/FakeSpeaker.qml simulator/FakeSurface.qml simulator/FakeWindow.qml simulator/FakeBattery.qml
        simulator/FakeComms.qml simulator/FakeVoice.qml simulator/FakeGroceries.qml simulator/FakeHouse.qml simulator/FakeSceneSave.qml simulator/FakeRecipes.qml simulator/FakeWake.qml simulator/FakeAppearance.qml simulator/FakeCamera.qml
        simulator/Fixtures.qml simulator/doorbell-clip.gif simulator/doorbell-call-frame.jpg
        simulator/TitleFixtures.js simulator/title-art/keepers.jpg simulator/title-art/lanternfish.jpg
        simulator/title-art/tapes-still.jpg simulator/title-art/winter.jpg simulator/title-art/harbor.jpg
        simulator/title-art/saltmarsh.jpg simulator/title-art/copper.jpg simulator/title-art/marrow.jpg
        "${RUPERT_PROTOCOL_GENERATED}/fake_responses.js")
    # The fake's room data, generated beside protocol_limits.h; FakeTransport.qml imports it.
    if(NOT EXISTS "${RUPERT_PROTOCOL_GENERATED}/fake_responses.js")
        message(FATAL_ERROR "fake_responses.js not found in ${RUPERT_PROTOCOL_GENERATED}: the simulator needs it")
    endif()
    set_source_files_properties("${RUPERT_PROTOCOL_GENERATED}/fake_responses.js" PROPERTIES QT_RESOURCE_ALIAS simulator/fake_responses.js)
    qt_add_executable(surface-simulator simulator/main.cpp simulator/bridge.h)
    target_link_libraries(surface-simulator PRIVATE Qt6::Gui Qt6::Qml Qt6::Quick Qt6::QuickControls2)
    qt_add_resources(surface-simulator ui PREFIX / FILES ${SURFACE_UI_FILES})
    qt_add_resources(surface-simulator fixtures PREFIX / FILES ${SURFACE_FIXTURE_FILES})

    # Pack tests drive the real pack QML with the simulator's scripted transport.
    find_package(Qt6 6.5 COMPONENTS QuickTest QUIET)
    if(Qt6QuickTest_FOUND)
        qt_add_executable(surface-pack-tests tests/pack_test_main.cpp simulator/bridge.h)
        target_link_libraries(surface-pack-tests PRIVATE Qt6::Gui Qt6::Qml Qt6::Quick Qt6::QuickTest)
        target_compile_definitions(surface-pack-tests PRIVATE QUICK_TEST_SOURCE_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests")
        qt_add_resources(surface-pack-tests ui PREFIX / FILES ${SURFACE_UI_FILES})
        qt_add_resources(surface-pack-tests fixtures PREFIX / FILES ${SURFACE_FIXTURE_FILES})
        add_test(NAME surface-packs COMMAND surface-pack-tests)
        set_tests_properties(surface-packs PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    endif()
endif()
enable_testing()
qt_add_executable(surface-tests tests/model_test.cpp)
target_link_libraries(surface-tests PRIVATE surface-core Qt6::Test)
add_test(NAME surface-model COMMAND surface-tests)

qt_add_executable(transport-probe tests/transport_probe.cpp)
target_link_libraries(transport-probe PRIVATE surface-core)

# The shared protocol frames (protocol/schemas/frames) through this build's own checks; run by
# tools/codegen/tests/test_runtime_equivalence.py, which compares them with the schemas.
qt_add_executable(protocol-frames-check tests/frames_check.cpp)
target_link_libraries(protocol-frames-check PRIVATE surface-core)
set_target_properties(protocol-frames-check PROPERTIES MACOSX_BUNDLE OFF)

find_package(Python3 COMPONENTS Interpreter)
if(Python3_Interpreter_FOUND)
    add_test(NAME runtime-startup COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/startup_test.py $<TARGET_FILE:rupert-surface>)
    add_test(NAME surface-pack-load COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/pack_load_test.py $<TARGET_FILE:rupert-surface>)
    add_test(NAME runtime-unit COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/unit_read_test.py $<TARGET_FILE:rupert-surface>)
    # The tv-titles-v1 decoder against the contract's shared frames (beside protocol_limits.h in
    # the repository; a build from an archive of runtime/ alone has none and skips this).
    get_filename_component(RUPERT_PROTOCOL_FRAMES "${RUPERT_PROTOCOL_GENERATED}/../frames" ABSOLUTE)
    if(EXISTS "${RUPERT_PROTOCOL_FRAMES}/tv-titles-v1.json")
        add_test(NAME tv-titles-frames COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/tv_titles_frames_test.py
                 $<TARGET_FILE:protocol-frames-check> ${RUPERT_PROTOCOL_FRAMES})
    endif()
endif()

# The pictures of the TV's titles: what the image provider takes and serves (title_thumbs.h).
qt_add_executable(title-thumbs-tests tests/title_thumbs_test.cpp title_thumbs.h)
target_link_libraries(title-thumbs-tests PRIVATE Qt6::Gui Qt6::Quick Qt6::Test)
target_include_directories(title-thumbs-tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR})
add_test(NAME title-thumbs COMMAND title-thumbs-tests)
set_tests_properties(title-thumbs PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

# The camera: its view, its shutter and what it hands over (photo_camera.h).
qt_add_executable(photo-camera-tests tests/photo_camera_test.cpp photo_camera.h)
target_link_libraries(photo-camera-tests PRIVATE Qt6::Gui Qt6::Quick Qt6::Test)
target_include_directories(photo-camera-tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR})
add_test(NAME photo-camera COMMAND photo-camera-tests)
set_tests_properties(photo-camera PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

qt_add_executable(surface-binding-tests tests/binding_test.cpp brightness.h battery.h doorbell_alert.h doorbell_call_sound.h tv_hold.h speaker.h voice_note.h message_alert.h appearance.h)
target_link_libraries(surface-binding-tests PRIVATE surface-core Qt6::Test)
add_test(NAME surface-bindings COMMAND surface-binding-tests)
