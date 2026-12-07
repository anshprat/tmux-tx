// txn owns its build for one reason: the live <terminal> element.
// `terminal_sessions = true` makes the Native SDK resolve the lazy ghostty
// pin in build.zig.zon (libghostty-vt, the terminal emulator). The rest is
// the standard app build.
const std = @import("std");
const native_sdk = @import("native_sdk");

pub fn build(b: *std.Build) void {
    _ = native_sdk.addAppArtifacts(b, b.dependency("native_sdk", .{}), .{
        .name = "txn",
        .terminal_sessions = true,
    });
}
