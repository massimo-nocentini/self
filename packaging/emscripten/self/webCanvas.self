'WebAssembly / Browser Morphic (UI2) Canvas & Event Backend for Self'

"Defines globals webGlobals, implementing the abstractWindowCanvas,
 abstractPixmapCanvas, abstractUI2Event, font, paint, and display protocols
 on top of the binary 2D command buffer primitives in webDisplayPrims.cpp."

[
  globals _AddSlots: ( |
    webGlobals = ( |
      parent* = traits oddball.

      "--- Screen & Display ---"
      screen = ( |
        parent* = traits oddball.
        depth = 32.
        width  = ( _WebDisplayWidth ).
        height = ( _WebDisplayHeight ).
        size   = ( width @ height ).
        bounds = ( (0 @ 0) ## size ).
      | ).

      display = ( |
        parent* = traits oddball.
        name = 'web'.
        serverName = 'web'.
        screen = ( webGlobals screen ).
        isLive = true.
        isOpen = true.
        flush = ( _WebDisplayFlush. self ).
        syncDiscardingIf: b = ( _WebDisplayFlush. self ).
        close = ( self ).
        fetchFromClipboard = ( _WebClipboardGet ).
        fetchFromClipboardIfFail: fb = ( _WebClipboardGet ).
        storeInClipboard: s = ( _WebClipboardSet: s. self ).
        storeInClipboard: s IfFail: fb = ( _WebClipboardSet: s. self ).
        bell = ( self ).
      | ).

      "--- Paint Manager (direct RGBA pass-through) ---"
      paintManager = ( |
        parent* = traits clonable.
        copyForWindow: win Client: wld = ( copy ).
        indexForColor: c = ( c ).
        close = ( self ).
      | ).

      "--- Font Struct & Dictionary ---"
      fontStruct = ( |
        parent* = traits clonable.
        fontSpec <- nil.
        fontSize <- 12.
        styleFlags <- 0.
        port <- nil.
        isLive = true.

        copyForFontSpec: fSpec = ( | f. nm. stl. st <- 0 |
          f: copy.
          f fontSpec: fSpec.
          f fontSize: (fSpec size max: 6).
          nm: fSpec name.
          stl: fSpec style.
          (stl matchesPattern: '*bold*' IgnoreCase: true) || [nm matchesPattern: '*bold*' IgnoreCase: true] ifTrue: [ st: st + 1 ].
          (stl matchesPattern: '*italic*' IgnoreCase: true) || [stl matchesPattern: '*oblique*' IgnoreCase: true] || [nm matchesPattern: '*italic*' IgnoreCase: true] ifTrue: [ st: st + 2 ].
          (nm matchesPattern: '*courier*' IgnoreCase: true) || [nm matchesPattern: '*mono*' IgnoreCase: true] || [nm matchesPattern: '*fixed*' IgnoreCase: true] || [nm matchesPattern: '*typewriter*' IgnoreCase: true] ifTrue: [ st: st + 4 ].
          (nm matchesPattern: '*times*' IgnoreCase: true) || [nm matchesPattern: '*palatino*' IgnoreCase: true] || [nm matchesPattern: '*serif*' IgnoreCase: true] ifTrue: [ st: st + 8 ].
          f styleFlags: st.
          f
        ).

        ascent        = ( (fontSize * 0.80) round ).
        descent       = ( (fontSize * 0.22) round ).
        descender     = ( descent ).
        leading       = ( (fontSize * 0.14) round max: 1 ).
        capHeight     = ( (fontSize * 0.72) round ).
        maxAscent     = ( ascent ).
        maxDescent    = ( descent ).
        height        = ( ascent + descent ).
        lineHeight    = ( ascent + descent + leading ).
        maxCharHeight = ( ascent + descent + leading ).
        maxWidth      = ( (fontSize * 0.85) round ).
        maxCharWidth  = ( maxWidth ).
        width         = ( maxWidth ).
        delete        = ( self ).
        xfont         = ( self ).
        fid           = ( self ).

        textWidth: aString = (
          _WebTextWidth: aString Size: fontSize Style: styleFlags
        ).
        widthOfString: s = ( textWidth: s ).
        heightOfString: s = ( height ).
        sizeOfString: s = ( (textWidth: s) @ height ).
        boundsOfString: s = ( (0 @ ascent negate) # ((textWidth: s) @ descent) ).
      | ).

      fontDictionary = ( |
        parent* = traits clonable.
        fonts <- dictionary copyRemoveAll.
        copy = ( | n | n: clone. n fonts: fonts copy. n ).
        copyRemoveAll = ( | n | n: clone. n fonts: dictionary copyRemoveAll. n ).
        idForFontSpec: fSpec WindowCanvas: wc = (
          fonts at: fSpec IfAbsentPut: [ webGlobals fontStruct copyForFontSpec: fSpec ]
        ).
        structForFontSpec: fSpec WindowCanvas: wc = (
          idForFontSpec: fSpec WindowCanvas: wc
        ).
        statePrintString = ( fonts size printString , ' entries' ).
      | ).

      "--- Graphics Context ---"
      gc = ( |
        parent* = traits clonable.
        surfaceId <- 0.
        currentColor <- nil.
        currentFont <- nil.
        currentLineWidth <- 1.
        clipRect <- nil.
        isLive = true.

        copyForSurface: sid = ( | g |
          g: copy.
          g surfaceId: sid.
          g currentColor: paint named: 'black'.
          g currentFont: (webGlobals fontStruct copyForFontSpec: (fontSpec copyName: 'helvetica' Size: 12)).
          g
        ).

        foreground: c = ( | r. g. b |
          c ifNil: [ ^ self ].
          currentColor: c.
          r: (c red * 255.0) round.
          g: (c green * 255.0) round.
          b: (c blue * 255.0) round.
          _WebSetColorR: r G: g B: b A: 255.
          self
        ).

        font: f = (
          currentFont: f.
          self
        ).

        lineWidth: w = (
          currentLineWidth: (w round max: 1).
          self
        ).

        getClipRectangle = ( clipRect ).
        setClipRectangle: r = ( clipRect: r. self ).
        setNoClipMask = ( clipRect: nil. self ).
        delete = ( self ).
      | ).

      "--- Drawable (surfaceId 0 = main window, >0 = offscreen layer) ---"
      drawable = ( |
        parent* = traits clonable.
        surfaceId <- 0.
        width <- 1280.
        height <- 800.
        liveFlag <- true.
        gc <- nil.

        isLive = ( liveFlag ).
        depth = 32.
        screen = ( webGlobals screen ).
        display = ( webGlobals display ).
        size = ( width @ height ).

        copyForMainWindowWidth: w Height: h = ( | d |
          d: copy.
          d surfaceId: 0.
          d width: w.
          d height: h.
          d liveFlag: true.
          d gc: (webGlobals gc copyForSurface: 0).
          d
        ).

        copyOffscreenWidth: w Height: h = ( | d. sid |
          d: copy.
          sid: (_WebSurfaceCreateWidth: (w max: 1) Height: (h max: 1)).
          d surfaceId: sid.
          d width: (w max: 1).
          d height: (h max: 1).
          d liveFlag: true.
          d gc: (webGlobals gc copyForSurface: sid).
          d
        ).

        close = (
          liveFlag && [ surfaceId > 0 ] ifTrue: [
            _WebSurfaceDestroy: surfaceId.
          ].
          liveFlag: false.
          self
        ).
        delete = ( close ).

        fillRectangle: r GC: aGC = (
          _WebFillRectSurface: surfaceId
                            X: r left round
                            Y: r top round
                            W: r width round
                            H: r height round.
          self
        ).

        drawRectangle: r GC: aGC = (
          drawRectangle: r Width: 1 GC: aGC
        ).

        drawRectangle: r Width: w GC: aGC = (
          _WebStrokeRectSurface: surfaceId
                              X: r left round
                              Y: r top round
                              W: r width round
                              H: r height round
                          Width: (w round max: 1).
          self
        ).

        drawPoint: pt GC: aGC = (
          _WebFillRectSurface: surfaceId X: pt x round Y: pt y round W: 1 H: 1.
          self
        ).

        drawLine: pt1 To: pt2 GC: aGC = (
          drawLine: pt1 To: pt2 Width: 1 GC: aGC
        ).

        drawLine: pt1 To: pt2 Width: w GC: aGC = (
          _WebLineSurface: surfaceId
                       X1: pt1 x round Y1: pt1 y round
                       X2: pt2 x round Y2: pt2 y round
                    Width: (w round max: 1).
          self
        ).

        drawLines: ptList GC: aGC = (
          drawLines: ptList Width: 1 GC: aGC
        ).

        drawLines: ptList Width: w GC: aGC = ( | xs. ys. n |
          n: ptList size.
          n < 2 ifTrue: [ ^ self ].
          xs: vector copySize: n.
          ys: vector copySize: n.
          ptList do: [ | :pt. :i |
            xs at: i Put: pt x round.
            ys at: i Put: pt y round.
          ].
          _WebPolySurface: surfaceId Xs: xs Ys: ys Fill: false Closed: false Width: (w round max: 1).
          self
        ).

        drawPolygonIntegerXs: xs Ys: ys GC: aGC = (
          _WebPolySurface: surfaceId Xs: xs Ys: ys Fill: false Closed: true Width: (aGC currentLineWidth max: 1).
          self
        ).

        fillPolygonIntegerXs: xs Ys: ys GC: aGC = (
          _WebPolySurface: surfaceId Xs: xs Ys: ys Fill: true Closed: true Width: 1.
          self
        ).

        drawArcWithin: r From: startAngle Spanning: spanAngle GC: aGC = (
          drawArcWithin: r From: startAngle Spanning: spanAngle Width: 1 GC: aGC
        ).

        drawArcWithin: r From: startAngle Spanning: spanAngle Width: w GC: aGC = (
          _WebArcSurface: surfaceId
                       X: r left round Y: r top round
                       W: r width round H: r height round
                   Start: (startAngle * 64) round
                    Span: (spanAngle * 64) round
                    Fill: false
                   Width: (w round max: 1).
          self
        ).

        fillArcWithin: r From: startAngle Spanning: spanAngle GC: aGC = (
          _WebArcSurface: surfaceId
                       X: r left round Y: r top round
                       W: r width round H: r height round
                   Start: (startAngle * 64) round
                    Span: (spanAngle * 64) round
                    Fill: true
                   Width: 1.
          self
        ).

        bezier: pt1 Control: c1 Control: c2 To: pt2 Width: w = ( | v |
          v: vector copySize: 8.
          v at: 0 Put: pt1 x round. v at: 1 Put: pt1 y round.
          v at: 2 Put: c1 x round.  v at: 3 Put: c1 y round.
          v at: 4 Put: c2 x round.  v at: 5 Put: c2 y round.
          v at: 6 Put: pt2 x round. v at: 7 Put: pt2 y round.
          _WebBezierSurface: surfaceId Coords: v Width: (w round max: 1).
          self
        ).

        drawString: str At: pt GC: aGC = ( | f |
          str isEmpty ifTrue: [ ^ self ].
          f: aGC currentFont.
          f ifNil: [ f: (webGlobals fontStruct copyForFontSpec: (fontSpec copyName: 'helvetica' Size: 12)) ].
          _WebTextSurface: surfaceId
                        X: pt x round
                        Y: pt y round
                     Size: f fontSize
                    Style: f styleFlags
                     Text: str.
          self
        ).

        copyArea: rect To: dstDrawable At: pt GC: srcGC = (
          _WebCopyAreaSrc: surfaceId
                       SX: rect left round
                       SY: rect top round
                        W: rect width round
                        H: rect height round
                      Dst: dstDrawable surfaceId
                       DX: pt x round
                       DY: pt y round.
          self
        ).

        withClip: newClip Do: blk = (
          _WebSaveClipSurface: surfaceId
                            X: newClip left round
                            Y: newClip top round
                            W: newClip width round
                            H: newClip height round.
          blk _OnNonLocalReturn: [ _WebRestoreSurface: surfaceId ].
          _WebRestoreSurface: surfaceId.
          self
        ).

        translucentlyDo: blk = (
          _WebSetAlphaSurface: surfaceId Alpha: 128.
          blk _OnNonLocalReturn: [ _WebSetAlphaSurface: surfaceId Alpha: 255 ].
          _WebSetAlphaSurface: surfaceId Alpha: 255.
          self
        ).

        withAntialiasing: bool Do: blk = ( blk value. self ).
      | ).

      "--- Raw Event Wrapper ---"
      rawEvent = ( |
        parent* = traits clonable.
        evType <- 0.
        x <- 0.
        y <- 0.
        code <- 0.
        mods <- 0.
        ch <- 0.
        ts <- 0.
        isMotionEvent = ( evType = 7 ).
        delete = ( self ).
      | ).

      "--- UI2 Event (mapped from browser DOM events) ---"
      ui2Event = ( |
        parent* = traits abstractUI2Event.
        bounds <- rectangle.
        cursorPoint <- 0 @ 0.
        keySym <- 0.
        keycode <- 0.
        keystrokes <- ''.
        sourceHand <- nil.
        state <- 0.
        timeStamp <- 0.
        type <- 'ignore'.
        wheelDelta <- 0.

        "Modifier bitmask matching browser keymap.js:
         bit0=shift(1), bit1=ctrl(2), bit2=alt(4), bit3=meta/cmd(8),
         bit4=leftMouse(16), bit5=middleMouse(32), bit6=rightMouse(64), bit7=capsLock(128)"
        shiftMask       = 1.
        controlMask     = 2.
        altMask         = 4.
        optionMask      = 4.
        altGraphicMask  = 4.
        commandMask     = 8.
        metaMask        = 8.
        leftMouseMask   = 16.
        middleMouseMask = 32.
        rightMouseMask  = 64.
        anyMouseMask    = 112.
        capsLockMask    = 128.
        shiftLockMask   = 128.
        numLockMask     = 256.

        doesPlatformReportDoubleClicks = false.
        isOKToUseMyTimeStampForMenus = true.

        keyCapForCharacter: c = (
          c asByte = 28 ifTrue: [ ^ keyCaps arrows left ].
          c asByte = 29 ifTrue: [ ^ keyCaps arrows right ].
          c asByte = 30 ifTrue: [ ^ keyCaps arrows up ].
          c asByte = 31 ifTrue: [ ^ keyCaps arrows down ].
          resend.keyCapForCharacter: c
        ).

        copyFrom: rawEvt LastCursor: lastCursor = ( | e. t |
          e: copy.
          t: rawEvt evType.
          e cursorPoint: (rawEvt x @ rawEvt y).
          e state: rawEvt mods.
          e keycode: rawEvt code.
          e keySym: rawEvt code.
          e timeStamp: rawEvt ts.
          e wheelDelta: 0.
          e keystrokes: ''.
          t = 1  ifTrue: [ e type: 'leftMouseDown'.   ^ e ].
          t = 2  ifTrue: [ e type: 'leftMouseUp'.     ^ e ].
          t = 3  ifTrue: [ e type: 'middleMouseDown'. ^ e ].
          t = 4  ifTrue: [ e type: 'middleMouseUp'.   ^ e ].
          t = 5  ifTrue: [ e type: 'rightMouseDown'.  ^ e ].
          t = 6  ifTrue: [ e type: 'rightMouseUp'.    ^ e ].
          t = 7  ifTrue: [ e type: 'mouseMotion'.     ^ e ].
          t = 8  ifTrue: [
            e type: 'keyDown'.
            rawEvt ch > 0 ifTrue: [ e keystrokes: (rawEvt ch asCharacter) ].
            ^ e
          ].
          t = 9  ifTrue: [
            e type: 'keyUp'.
            rawEvt ch > 0 ifTrue: [ e keystrokes: (rawEvt ch asCharacter) ].
            ^ e
          ].
          t = 10 ifTrue: [
            e type: 'windowExpose'.
            e bounds: ((0 @ 0) ## (_WebDisplayWidth @ _WebDisplayHeight)).
            ^ e
          ].
          t = 11 ifTrue: [
            e type: 'windowResize'.
            e bounds: ((0 @ 0) ## (rawEvt x @ rawEvt y)).
            ^ e
          ].
          t = 12 ifTrue: [
            e type: 'wheelMovedInY'.
            e wheelDelta: rawEvt code.
            ^ e
          ].
          t = 13 ifTrue: [
            e type: 'wheelMovedInX'.
            e wheelDelta: rawEvt code.
            ^ e
          ].
          e type: 'ignore'.
          e
        ).

        adjustForCanvas: aWindowCanvas = (
          aWindowCanvas isOpen ifFalse: [ ^ self ].
          windowResize ifTrue: [
            aWindowCanvas cachedSize: bounds size.
            aWindowCanvas platformWindow width: bounds width.
            aWindowCanvas platformWindow height: bounds height.
            aWindowCanvas drawable width: bounds width.
            aWindowCanvas drawable height: bounds height.
          ].
          resend.adjustForCanvas: aWindowCanvas.
          self
        ).
      | ).

      "--- Platform Window ---"
      platformWindow = ( |
        parent* = traits clonable.
        width <- 1280.
        height <- 800.
        pos <- 0 @ 0.
        openFlag <- false.
        drawableObj <- nil.
        evtScratch <- vector copySize: 7.

        display = ( webGlobals display ).
        serverName = 'web'.
        isOpen = ( openFlag ).
        isLive = ( openFlag ).
        drawable = ( drawableObj ).
        grafPort = ( drawableObj ).
        gc = ( drawableObj gc ).
        size = ( _WebDisplayWidth @ _WebDisplayHeight ).
        outerSize = ( size ).
        size: pt = ( width: pt x. height: pt y. drawableObj ifNotNil: [ drawableObj width: width. drawableObj height: height ]. self ).
        outerSize: pt = ( size: pt ).
        position = ( pos ).
        position: pt = ( pos: pt. self ).
        innerOriginOffsetFromBorder = ( 0 @ 0 ).
        globalToLocal: pt = ( pt ).
        localToGlobal: pt = ( pt ).
        freezeSize: s = ( self ).
        ungrabPointer = ( self ).
        warpPointerTo: pt = ( self ).
        name: s = ( self ).
        iconName: s = ( self ).
        flush = ( _WebDisplayFlush. self ).
        fetchFromClipboard = ( _WebClipboardGet ).
        fetchFromClipboardIfFail: fb = ( _WebClipboardGet ).
        storeInClipboard: s = ( _WebClipboardSet: s. self ).
        storeInClipboard: s IfFail: fb = ( _WebClipboardSet: s. self ).

        openDisplay: displayName BoundingBox: bbox WindowName: wn = ( | w. h |
          w: _WebDisplayWidth.
          h: _WebDisplayHeight.
          width: w.
          height: h.
          pos: 0 @ 0.
          drawableObj: (webGlobals drawable copyForMainWindowWidth: w Height: h).
          evtScratch: (vector copySize: 7).
          openFlag: true.
          self
        ).

        close = (
          openFlag: false.
          drawableObj ifNotNil: [ drawableObj close ].
          self
        ).

        eventsPending = ( _WebDisplayEventsPending ).

        nextEvent = ( | e |
          e: webGlobals rawEvent copy.
          (_WebDisplayNextEvent: evtScratch) ifTrue: [
            e evType: (evtScratch at: 0).
            e x:      (evtScratch at: 1).
            e y:      (evtScratch at: 2).
            e code:   (evtScratch at: 3).
            e mods:   (evtScratch at: 4).
            e ch:     (evtScratch at: 5).
            e ts:     (evtScratch at: 6).
          ].
          e
        ).

        peekEvent = ( | e |
          e: webGlobals rawEvent copy.
          (_WebDisplayPeekEvent: evtScratch) ifTrue: [
            e evType: (evtScratch at: 0).
            e x:      (evtScratch at: 1).
            e y:      (evtScratch at: 2).
            e code:   (evtScratch at: 3).
            e mods:   (evtScratch at: 4).
            e ch:     (evtScratch at: 5).
            e ts:     (evtScratch at: 6).
          ].
          e
        ).
      | ).

      "--- Offscreen Buffer / Pixmap Canvas ---"
      bufferCanvas = ( |
        parent* = traits abstractPixmapCanvas.
        offset <- 0 @ 0.
        scale <- 1.
        clip <- nil.
        redrawBox <- nil.
        colorLocked <- false.
        winCanvas <- nil.
        pixMap <- nil.

        drawable = ( pixMap ).
        gc = ( pixMap gc ).
        gcIfFail: fb = ( pixMap ifNil: fb IfNotNil: [ pixMap gc ] ).
        isOpen = ( pixMap isNil not && [ pixMap isLive ] ).
        width  = ( pixMap ifNil: 0 IfNotNil: [ pixMap width ] ).
        height = ( pixMap ifNil: 0 IfNotNil: [ pixMap height ] ).
        size   = ( width @ height ).
        indexForColor: c = ( c ).
        display = ( webGlobals display ).

        initForSameScreenAs: aWindowCanvas Width: w Height: h Depth: d = (
          winCanvas: aWindowCanvas.
          pixMap: (webGlobals drawable copyOffscreenWidth: w Height: h).
          self
        ).

        copyForWindowCanvas: wc Bounds: b = (
          copy initForSameScreenAs: wc Width: b width Height: b height Depth: 32
        ).

        close = (
          pixMap ifNotNil: [ pixMap close ].
          self
        ).

        bezier: pt1 Control: c1 Control: c2 To: pt2 Width: w Color: c = (
          setColor: c.
          drawable bezier: (transformPt: pt1)
                  Control: (transformPt: c1)
                  Control: (transformPt: c2)
                       To: (transformPt: pt2)
                    Width: w.
          self
        ).

        withClip: newClip Do: blk = (
          drawable withClip: (transformRect: newClip) Do: blk.
          self
        ).

        translucentlyDo: blk = (
          drawable translucentlyDo: blk.
          self
        ).

        withMask: m Offset: o Do: blk = ( blk value. self ).

        drawFromImage: aUI2Image = ( | w. h. px. cols. trans. hasTrans. rgba. n. idx. col. o |
          w: aUI2Image width.
          h: aUI2Image height.
          initForSameScreenAs: winCanvas Width: w Height: h Depth: 32.
          px: aUI2Image pixelData.
          cols: aUI2Image colors.
          trans: aUI2Image transparentPixelValue.
          hasTrans: aUI2Image masked.
          n: w * h.
          rgba: byteVector copySize: (n * 4).
          0 to: (n - 1) Do: [ | :i |
            idx: (px at: i IfAbsent: 0).
            o: i * 4.
            (hasTrans && [ idx = trans ]) ifTrue: [
              rgba at: o     Put: 0.
              rgba at: o + 1 Put: 0.
              rgba at: o + 2 Put: 0.
              rgba at: o + 3 Put: 0.
            ] False: [
              col: (cols at: idx IfAbsent: [ paint named: 'black' ]).
              rgba at: o     Put: ((col red   * 255.0) round).
              rgba at: o + 1 Put: ((col green * 255.0) round).
              rgba at: o + 2 Put: ((col blue  * 255.0) round).
              rgba at: o + 3 Put: 255.
            ].
          ].
          _WebPutRGBASurface: pixMap surfaceId W: w H: h Bytes: rgba.
          self
        ).

        drawMaskFromImage: x = ( self ).
      | ).

      "--- Main Window Canvas ---"
      windowCanvas = ( |
        parent* = traits abstractWindowCanvas.
        offset <- 0 @ 0.
        scale <- 1.
        clip <- nil.
        redrawBox <- nil.
        colorLocked <- false.
        cachedPosition <- 0 @ 0.
        cachedSize <- 1280 @ 800.
        colorDict <- nil.
        fontMap <- nil.
        imageDict <- dictionary copyRemoveAll.
        grayMask <- nil.
        platformWindow <- nil.
        redrawWindow <- true.

        display = ( webGlobals display ).
        displayName = 'web'.
        window = ( platformWindow ).
        drawable = ( platformWindow drawable ).
        grafPort = ( platformWindow drawable ).
        gc = ( platformWindow gc ).
        gcIfFail: fb = ( platformWindow ifNil: fb IfNotNil: [ platformWindow gc ] ).
        isOpen = ( platformWindow ifNil: false IfNotNil: [ platformWindow isOpen ] ).
        indexForColor: c = ( c ).
        pixmapCanvasPrototypeForMyScreen = ( webGlobals bufferCanvas ).
        ui2Event = ( webGlobals ui2Event ).
        eventsPending = ( platformWindow eventsPending ).
        nextEvent = ( platformWindow nextEvent ).
        peekEvent = ( platformWindow peekEvent ).
        hasSizeChanged = ( cachedSize != platformWindow size ).
        innerOriginOffsetFromBorder = ( 0 @ 0 ).
        innerPosition = ( position ).
        position = ( cachedPosition ).
        position: pt = ( cachedPosition: pt. self ).
        size = ( platformWindow isLive ifTrue: [ platformWindow size ] False: [ cachedSize ] ).
        size: pt = ( cachedSize: pt. platformWindow size: pt. self ).
        width = ( size x ).
        height = ( size y ).

        openForWorld: wld OnDisplay: displayName At: pt Width: w Height: h = (
          wld doubleBuffering: true.
          platformWindow: webGlobals platformWindow copy.
          platformWindow openDisplay: 'web'
                         BoundingBox: ((0 @ 0) ## (_WebDisplayWidth @ _WebDisplayHeight))
                          WindowName: wld name.
          cachedPosition: 0 @ 0.
          cachedSize: platformWindow size.
          fontMap: webGlobals fontDictionary copyRemoveAll.
          colorDict: webGlobals paintManager copyForWindow: platformWindow Client: wld.
          imageDict: dictionary copyRemoveAll.
          self
        ).

        close = (
          platformWindow ifNotNil: [ platformWindow close ].
          self
        ).

        bezier: pt1 Control: c1 Control: c2 To: pt2 Width: w Color: c = (
          setColor: c.
          drawable bezier: (transformPt: pt1)
                  Control: (transformPt: c1)
                  Control: (transformPt: c2)
                       To: (transformPt: pt2)
                    Width: w.
          self
        ).

        withClip: newClip Do: blk = (
          drawable withClip: (transformRect: newClip) Do: blk.
          self
        ).

        translucentlyDo: blk = (
          drawable translucentlyDo: blk.
          self
        ).

        withMask: m Offset: o Do: blk = ( blk value. self ).

        pixmapCacheEntry = ( |
          parent* = traits clonable.
          pixmap <- nil.
          mask <- nil.
          lastUsed <- nil.
        | ).

        updatePixmapCacheEntry: entry ForImage: image = ( | pm |
          pm: (webGlobals bufferCanvas copy).
          pm winCanvas: self.
          pm drawFromImage: image.
          entry pixmap: pm.
          entry mask: nil.
          image contentsChangedFlag: false.
          self
        ).
      | ).

      "Helper to launch the Morphic desktop cleanly in browser"
      openDesktop = (
        desktop isOpen ifFalse: [
          desktop openOnDisplay: 'web'.
        ].
        self
      ).
    | ).
  | ).
] value
