#import <AppKit/AppKit.h>
#include <node_api.h>

static napi_value WorkspaceRequest(napi_env env, const char *label, void (^request)(void (^)(BOOL))) {
  napi_deferred deferred;
  napi_value promise, name;
  napi_create_promise(env, &deferred, &promise);
  napi_create_string_utf8(env, label, NAPI_AUTO_LENGTH, &name);

  napi_threadsafe_function completion;
  if (napi_create_threadsafe_function(env, nullptr, nullptr, name, 0, 1, nullptr, nullptr, deferred,
      [](napi_env callbackEnv, napi_value, void *context, void *success) {
        if (!callbackEnv) return;
        napi_value result;
        napi_get_boolean(callbackEnv, success != nullptr, &result);
        napi_resolve_deferred(callbackEnv, static_cast<napi_deferred>(context), result);
      }, &completion) != napi_ok) {
    napi_value result;
    napi_get_boolean(env, false, &result);
    napi_resolve_deferred(env, deferred, result);
    return promise;
  }
  napi_unref_threadsafe_function(env, completion);
  request(^(BOOL success) {
    napi_call_threadsafe_function(completion, success ? completion : nullptr, napi_tsfn_nonblocking);
    napi_release_threadsafe_function(completion, napi_tsfn_release);
  });
  return promise;
}

napi_value RequestDefaultBrowser(napi_env env, napi_callback_info) {
  return WorkspaceRequest(env, "NOVA default browser request", ^(void (^finish)(BOOL)) {
    NSURL *appURL = NSBundle.mainBundle.bundleURL;
    [NSWorkspace.sharedWorkspace setDefaultApplicationAtURL:appURL toOpenURLsWithScheme:@"http" completionHandler:^(NSError *error) {
      // After a decline, a second request could show another confirmation.
      if (error) {
        finish(NO);
        return;
      }
      [NSWorkspace.sharedWorkspace setDefaultApplicationAtURL:appURL toOpenURLsWithScheme:@"https" completionHandler:^(NSError *httpsError) {
        finish(httpsError == nil);
      }];
    }];
  });
}

napi_value OpenUniversalLink(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argument;
  char input[2049];
  size_t length = 0;
  if (napi_get_cb_info(env, info, &argc, &argument, nullptr, nullptr) != napi_ok || argc != 1 ||
      napi_get_value_string_utf8(env, argument, nullptr, 0, &length) != napi_ok || length > 2048 ||
      napi_get_value_string_utf8(env, argument, input, sizeof(input), nullptr) != napi_ok) {
    napi_throw_type_error(env, nullptr, "Expected a valid universal link");
    return nullptr;
  }
  NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:input]];
  return WorkspaceRequest(env, "NOVA universal link", ^(void (^finish)(BOOL)) {
    NSWorkspaceOpenConfiguration *configuration = [NSWorkspaceOpenConfiguration configuration];
    if (![url.scheme isEqualToString:@"https"] || !url.host.length || url.user || url.password ||
        ![configuration respondsToSelector:@selector(setRequiresUniversalLinks:)]) {
      finish(NO);
      return;
    }
    configuration.requiresUniversalLinks = YES;
    [NSWorkspace.sharedWorkspace openURL:url configuration:configuration completionHandler:^(NSRunningApplication *application, NSError *error) {
      finish(application != nil && error == nil);
    }];
  });
}
