<!-- haots-doc-version: 10 -->
# Native bridge

```ts
import { jsCallNative, onNativeEvent } from '@haots/backend-native';

const model = await jsCallNative<string>('getDeviceModel', null, { timeoutMs: 5000 });
const unsubscribe = onNativeEvent<{ level: number }>('batteryChanged', data => {
  console.log(data.level);
});
// Call unsubscribe() when finished.
```

Arguments and results must be JSON-serializable. A missing handler, a native
error, or a timeout rejects the Promise. A timeout does not cancel native work.
Events are delivered on the JS thread and are not replayed.

## Android

Register in `HaoGameActivity.onCreate` before `super.onCreate`.

```java
HaoNativeBridge.setHandler((id, method, json) -> {
    if ("getDeviceModel".equals(method)) {
        HaoNativeBridge.resolve(id, org.json.JSONObject.quote(android.os.Build.MODEL));
    } else {
        HaoNativeBridge.reject(id, "Unknown method");
    }
});
```

Use `HaoNativeBridge.emit(name, payloadJson)` to send an event. Replies and
events may be sent from any thread after the native library loads. Use
`runOnUiThread` for UI operations.

## iOS

Import `HaoGame/HaoNativeBridge.h` from Objective-C++ or the Swift bridging
header. Register a `hao_bridge_handler` using `hao_bridge_set_handler`
before calling `hao_run_ios_main` in `SDL_main`. Reply with
`hao_bridge_resolve(id, resultJson)` or `hao_bridge_reject(id, message)`.
Use `hao_bridge_emit(name, payloadJson)` for events.

The callback runs on the engine thread. Copy its strings before returning if
needed for asynchronous work. Replies and events can come from any thread.
Validate method names and arguments in each platform handler.

## Native bridge and platform

After `installNativePlatform()`, use `getRuntimePlatform()` from `@haots/core` for the cached runtime and OS. The host supplies `getPlatform()`; older hosts report unknown.

`jsCallNative` returns a Promise for a JSON result. Pass `{ timeoutMs: 5000 }` as the third argument to limit the wait. `onNativeEvent` returns an unsubscribe function. Register handlers in HaoEngineCpp platform code and emit events through its native bridge API. See the framework README and HaoEngineCpp `docs/native-bridge.md` for examples.
