#import <Cocoa/Cocoa.h>

static void (*deliver)(unsigned char, const char *);

@interface InterferenceMenu : NSObject
@end

@implementation InterferenceMenu
- (void)willLaunch:(NSNotification *)note {
    [NSAppleEventManager.sharedAppleEventManager setEventHandler:self
        andSelector:@selector(openDocuments:reply:) forEventClass:kCoreEventClass
        andEventID:kAEOpenDocuments];
}

- (void)openDocuments:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply {
    NSAppleEventDescriptor *items = [event paramDescriptorForKeyword:keyDirectObject];
    for (NSInteger i = 1; i <= items.numberOfItems; i++) {
        NSURL *url = [items descriptorAtIndex:i].fileURLValue;
        if (url.isFileURL && url.fileSystemRepresentation)
            deliver(0, url.fileSystemRepresentation);
    }
}

- (void)command:(NSMenuItem *)item {
    deliver((unsigned char)item.tag, NULL);
}

// Let native file panels handle their own text editing and keyboard shortcuts.
- (BOOL)validateMenuItem:(NSMenuItem *)item {
    return !NSApp.modalWindow && ![NSApp.keyWindow isKindOfClass:NSPanel.class];
}
@end

static InterferenceMenu *handler;
void prepare_documents(void (*callback)(unsigned char, const char *)) {
    @autoreleasepool {
        deliver = callback;
        handler = [InterferenceMenu new];
        [NSNotificationCenter.defaultCenter addObserver:handler selector:@selector(willLaunch:)
            name:NSApplicationWillFinishLaunchingNotification object:nil];
    }
}

static NSMenu *menu(NSString *title) {
    NSMenu *submenu = [[NSMenu alloc] initWithTitle:title];
    [NSApp.mainMenu addItemWithTitle:title action:nil keyEquivalent:@""].submenu = submenu;
    return submenu;
}

static void add(NSMenu *menu, NSString *title, NSString *key) {
    NSMenuItem *item = [menu addItemWithTitle:title action:@selector(command:)
        keyEquivalent:key.lowercaseString];
    item.tag = [key characterAtIndex:0];
    item.target = handler;
    if ([key isEqual:key.uppercaseString])
        item.keyEquivalentModifierMask |= NSEventModifierFlagShift;
}

void install_menus(void) {
    NSMenu *application = [NSApp.mainMenu itemAtIndex:0].submenu;
    // Use the window close path so running exports can cancel before exit.
    for (NSMenuItem *item in application.itemArray)
        if (item.action == @selector(terminate:)) item.action = @selector(performClose:);
    NSMenu *file = menu(@"File");
    add(file, @"Open Image…", @"o");
    add(file, @"Export…", @"e");
    add(file, @"Share…", @"S");
    [file addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
    NSMenu *edit = menu(@"Edit");
    add(edit, @"Undo", @"z");
    add(edit, @"Redo", @"Z");
    [edit addItem:NSMenuItem.separatorItem];
    add(edit, @"Cut", @"x");
    add(edit, @"Copy", @"c");
    add(edit, @"Paste", @"v");
    add(edit, @"Select All", @"a");
    NSMenu *view = menu(@"View");
    NSMenuItem *full = [view addItemWithTitle:@"Toggle Full Screen"
        action:@selector(toggleFullScreen:) keyEquivalent:@"f"];
    full.keyEquivalentModifierMask |= NSEventModifierFlagControl;
    [view addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
}
