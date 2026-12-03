-- One pass over the scene. Record elapsed game-frame intervals in memory.
local cfg = require("rapidjson").decode([==[__CONFIG__]==])
local app, t = CS.UnityEngine.Application, CS.UnityEngine.Time
local prof, power = CS.UnityEngine.Profiling.Profiler, CS.AOE.GameCore.Performance
local camera = mgr.mapVisual.CameraCtrl
local zoom = mgr.infiniteZoomMgr
local z = zoom.CameraCtrl
local outside = InfiniteZoomCamera.OutSide
local budgetUtil, frameBudget
local budgetManagers = cfg.frameBudget and {"MapSignificanceMgr", "BatchViewMgr", "BattleHeadMgr", "BatchEntityMgr"}
local function size() return z:GetCameraSize(outside) end
local function ready()
    return app.identifier == cfg.package and app.isFocused and mgr.outsideMap.IsInOutside
        and mgr.scene:GetCurSceneName() == "OutsideScene" and not mgr.scene:Loading()
end
local prior = rawget(_G, "MapPerfCollector")
assert(not (prior and prior.running) and ready(), "outside map not ready or collector busy")
assert(not prof.enableBinaryLog and (prof.logFile or "") == "", "binary capture busy")
local x0, y0 = camera:GetCurrentViewPosGridXY()
local msgBoxName=assert(UIName.PopupBox_MsgBox,"message box registry unavailable")
assert(not mgr.ui:FindUI(msgBoxName),"MessageBox open at setup")
local s = {id=cfg.id, running=true, events={}, frameMs={},uiGuard={name=msgBoxName,checks=0,measuredIntervals=0},
           before={x=x0, y=y0, size=size(), power=power:IsPowerSavingModeOpen(),
                   active=power:IsInPowerSavingMode(), fps=app.targetFrameRate, profiler=prof.enabled}}
_G.MapPerfCollector = s
if cfg.raw then s.raw=app.persistentDataPath.."/map_perf/"..cfg.id..".raw" end
local gcOK=pcall(function() return CS.System.GC.CollectionCount(0) end)
local heapOK=pcall(function() return tonumber(prof.GetMonoUsedSizeLong()) end)
if gcOK then s.gcCollections={} end
if heapOK then s.managedHeapUsedBytes={} end
local lastGC
-- FrameTimingManager getters used by ProfileTestMgr return the previous rendered frame.
local ok, readDraw, readBatches, readPasses, readTris, readVerts = pcall(function()
    local f=CS.UnityEngine.FrameTimingManager
    return assert(f.GetDrawCalls),assert(f.GetBatches),assert(f.GetSetPassCalls),
           assert(f.GetTrianglesNum),assert(f.GetVerticesNum)
end)
local counters
if ok then
    counters={drawCalls={},batches={},setPassCalls={},triangles={},vertices={}}
    s.renderCounters=counters
end
local function check()
    assert(not s.cancelled and ready(), "cancelled, focus lost or scene changed")
    assert(not mgr.ui:FindUI(msgBoxName),"MessageBox obstructed the map")
    s.uiGuard.checks=s.uiGuard.checks+1
    assert(not power:IsPowerSavingModeOpen() and not power:IsInPowerSavingMode(), "power saving activated")
    assert(not s.targetFps or app.targetFrameRate == s.targetFps, "target FPS changed")
    if s.recording then assert(prof.enableBinaryLog and prof.logFile==s.raw,"lost raw ownership") end
end
local function sample(phase)
    local x,y = camera:GetCurrentViewPosGridXY()
    return {phase=phase, frame=t.frameCount, time=t.realtimeSinceStartup, gridX=x, gridY=y,
            size=size(), iconLayer=zoom:GetIconLayerLevel(), defaultLayer=zoom:IsDefaultLayer(),
            fps=app.targetFrameRate, power=power:IsPowerSavingModeOpen(), active=power:IsInPowerSavingMode()}
end
local function mark(name)
    check()
    local e=sample(name)
    s.events[#s.events+1]=e
    if cfg.frameBudget then
        -- BatchEntity 在 LateUpdate 结算。只在阶段边界的帧末读一次，避免逐帧查询。
        mgr.scheduler:ScheduleUpdateOnce(function()
            if t.frameCount ~= e.frame then return end
            e.pendingMapTasks = mgr.mapCore.MapSignificanceMgr.MapSignificanceTaskScheduler:GetPendingCounts()
            e.budgetEnabled = frameBudget.Enabled
            if not e.budgetEnabled then return end
            e.poolMs, e.managers = frameBudget.PoolMs, {}
            for _, manager in ipairs(budgetManagers) do
                local ok, frame, requested, granted, used = frameBudget.GetLastTurn(manager)
                if ok and frame == e.frame then
                    e.managers[manager] = {requestedMs=requested, grantedMs=granted, usedMs=used}
                end
            end
        end, e, EntityFuncType.OnFrameEnd, false)
    end
    if s.recording then
        ProfilerUtil.BeginSample("UP_PHASE|"..s.id.."|"..name.."|fc="..e.frame)
        ProfilerUtil.EndSample()
    end
    if gcOK and not lastGC then lastGC=CS.System.GC.CollectionCount(0) end
    s.measuring=name~="end"
end
local function tick()
    check()
    local first=t.frameCount
    WaitForUpdate(1)
    if s.measuring then
        s.uiGuard.measuredIntervals=s.uiGuard.measuredIntervals+1
        assert(t.frameCount==first+1,"missed a game frame")
        if cfg.frameBudget then
            local enabled, pool = frameBudget.Enabled, frameBudget.PoolMs
            assert(enabled == cfg.frameBudget.enabled, "FrameBudget arm changed")
            if enabled then
                assert(pool >= 0 and pool <= cfg.frameBudget.maxSharedBudgetMs, "FrameBudget pool out of range: "..pool)
                if cfg.frameBudget.minBudgetEveryNFrames == 1 then
                    assert(pool >= math.min(cfg.frameBudget.minSharedBudgetMs, cfg.frameBudget.maxSharedBudgetMs), "FrameBudget below floor")
                end
            end
            s.budgetChecks = (s.budgetChecks or 0) + 1
        end
        local i=#s.frameMs+1
        s.frameMs[i]=t.unscaledDeltaTime*1000
        if gcOK then
            local current=CS.System.GC.CollectionCount(0)
            s.gcCollections[i]=current-lastGC
            lastGC=current
        end
        if heapOK then s.managedHeapUsedBytes[i]=tonumber(prof.GetMonoUsedSizeLong()) end
        if counters then
            counters.drawCalls[i]=readDraw()
            counters.batches[i]=readBatches()
            counters.setPassCalls[i]=readPasses()
            counters.triangles[i]=readTris()
            counters.vertices[i]=readVerts()
        end
    end
end
local function waitFor(seconds)
    local deadline=t.realtimeSinceStartup+seconds
    repeat tick() until t.realtimeSinceStartup>=deadline
end
local function position(x,y,h)
    local a,b=camera:GetCurrentViewPosGridXY()
    return a==x and b==y and math.abs(size()-h)<0.1
end
local function move(x,y,h,seconds,restoring)
    local done=false
    camera:MoveToWorldPosWithSize(MapCoordUtil.ConvertGridToWorldPos(x,y),h,seconds,function() done=true end)
    local deadline=t.realtimeSinceStartup+seconds+6
    while not done and t.realtimeSinceStartup<deadline do
        if restoring then WaitForUpdate(1) else tick() end
    end
    assert(done and position(x,y,h),"camera failed to reach grid/size")
end
-- Convert the remaining ground displacement into a finger stroke inside the map area.
-- Re-project after each lift; the live camera includes perspective and release inertia.
local function nextStroke(x,y)
    local ground = camera.cameraCtrl:GetGroundPos()
    local delta = MapCoordUtil.ConvertGridToWorldPos(x,y) - (cfg.gameDrag and camera.cameraCtrl.CorePos or ground)
    delta.y = 0
    ground.y = 0.01
    local w,h = U3D.Screen.width, U3D.Screen.height
    local lo,hi = 0,1
    local stroke
    for i=1,13 do
        local fraction = i==1 and 1 or (lo+hi)/2
        local a = camera.camera:WorldToScreenPoint(ground + delta*(fraction/2))
        local b = camera.camera:WorldToScreenPoint(ground - delta*(fraction/2))
        if a.z>0 and b.z>0 and math.min(a.x,b.x)>w*.24 and math.max(a.x,b.x)<w*.77
            and math.min(a.y,b.y)>h*.24 and math.max(a.y,b.y)<h*.77 then
            stroke = {math.floor(a.x+.5),math.floor(h-a.y+.5),math.floor(b.x+.5),math.floor(h-b.y+.5)}
            if fraction==1 then break end
            lo=fraction
        else hi=fraction end
    end
    return assert(stroke,"target cannot be projected into the touch area")
end
local nameplateUI, previousPointerOverride, simulatedPress
local function dragTo(x,y,h,leg)
    local sim = CS.GestureSimulator
    local stop = t.realtimeSinceStartup + 90
    while not position(x,y,h) do
        local fromX,fromY=camera:GetCurrentViewPosGridXY()
        assert(leg.strokes<45 and t.realtimeSinceStartup<stop,
            ("drag stopped at %d,%d on the way to %d,%d"):format(fromX,fromY,x,y))
        local points = nextStroke(x,y)
        local height=U3D.Screen.height
        local near=math.max(math.abs(fromX-x),math.abs(fromY-y))<=4
        leg.strokes=leg.strokes+1
        local result
        simulatedPress=true
        local photo=cfg.mapScreenshot and leg.phase=="warmup-out" and not s.dragPhotoFrame
        sim.Drag3D(points[1],height-points[2],points[3],height-points[4],
            photo and 3 or 0.42,photo and 75 or 13,function(value) simulatedPress=false; result=value end)
        repeat
            tick()
            leg.frames=leg.frames+1
            if simulatedPress then
                leg.pressed=leg.pressed+1
                if nameplateUI.cameraDragNameplateHidden then
                    leg.hiddenWhilePressed=leg.hiddenWhilePressed+1
                    if photo then s.canPhotographDrag=true end
                end
            end
            assert(t.realtimeSinceStartup<stop,"Drag3D timeout")
        until result
        s.canPhotographDrag=false
        assert(result:sub(1,3)=="ok:",result)
        if near or position(x,y,h) then
            local finish=t.realtimeSinceStartup+2
            while camera.cameraCtrl:IsGestureMoving() and t.realtimeSinceStartup<finish do tick() end
        else
            tick()
        end
    end
end
local function panTo(x,y,h,phase)
    if not cfg.touchPan then return move(x,y,h,cfg.secondsPerLeg or 4) end
    local ui = mgr.mapVisual.UIMgr
    local leg = {phase=phase, strokes=0, frames=0, pressed=0, hiddenWhilePressed=0}
    s.touchLegs[#s.touchLegs+1] = leg
    if cfg.gameDrag then
        dragTo(x,y,h,leg)
        leg.x,leg.y=camera:GetCurrentViewPosGridXY()
        assert(leg.hiddenWhilePressed>0,"nameplates did not hide during "..phase)
        return
    end
    local deadline = t.realtimeSinceStartup + 50
    while not position(x,y,h) do
        assert(leg.strokes<30 and t.realtimeSinceStartup<deadline,"touch route failed to reach "..x..","..y)
        leg.strokes=leg.strokes+1
        s.strokeId=(s.strokeId or 0)+1
        s.stroke = nextStroke(x,y)
        repeat
            tick()
            leg.frames=leg.frames+1
            local down=ui:_IsPrimaryPointerPressed()
            if down then leg.pressed=leg.pressed+1 end
            if down and ui.cameraDragNameplateHidden then leg.hiddenWhilePressed=leg.hiddenWhilePressed+1 end
            assert(t.realtimeSinceStartup<deadline,"device touch timed out")
        until s.strokeAck==s.strokeId
        s.stroke=nil
        tick()
        tick()
    end
    leg.x,leg.y = camera:GetCurrentViewPosGridXY()
    assert(leg.hiddenWhilePressed>0, "no pressed frame with hidden nameplates: "..phase)
end
local function scale(h)
    local done=false
    local function finish() done=true end
    z:AutoScaleCamera(outside,h,3,finish,true,0,finish)
    local deadline=t.realtimeSinceStartup+9
    while not done and t.realtimeSinceStartup<deadline do tick() end
    assert(done and math.abs(size()-h)<0.1,"zoom endpoint not reached")
end
local function frequencyAnchor()
    local a=t.realtimeSinceStartup
    local utc=tonumber(CS.System.DateTime.UtcNow.Ticks)/10000000-62135596800
    return {unityBefore=a,utc=utc,unityAfter=t.realtimeSinceStartup}
end

local function capture()
    if cfg.frameBudget then
        budgetUtil = require("Util.FrameBudgetUtil")
        frameBudget = CS.AOE.FrameBudget
        s.budgetBefore = budgetUtil.GetConfig()
        budgetUtil.Configure(cfg.frameBudget)
        local applied = budgetUtil.GetConfig()
        for key,value in pairs(cfg.frameBudget) do assert(applied[key] == value, "FrameBudget setting: "..key) end
    end
    power:SetPowerSavingMode(false)
    local wake=t.realtimeSinceStartup+1.5
    repeat WaitForUpdate(1) until t.realtimeSinceStartup>=wake
    s.targetFps=app.targetFrameRate
    assert(s.targetFps>0,"missing target FPS")
    if cfg.frameBudget then assert(s.targetFps>1,"FrameBudget A/B requires a locked target FPS") end
    check()
    local h=cfg.height or (cfg.scene=="pan" and 81 or cfg.scene=="zoom" and 32 or 36)
    local high=170
    if cfg.fullZoom then
        h,high=z:GetMinSize(outside),z:GetMaxSize(outside)
        assert(h>0 and high>h,"invalid live zoom range")
        s.zoomRange={min=h,max=high}
    end
    local stillX,stillY,stillSize=x0,y0,s.before.size
    if cfg.scene=="still" and cfg.center then
        stillX,stillY,stillSize=cfg.center[1],cfg.center[2],cfg.height or s.before.size
        s.repositioned=true
        if not position(stillX,stillY,stillSize) then move(stillX,stillY,stillSize,1) end
        waitFor(1)
        s.center=sample("center")
        assert(position(stillX,stillY,stillSize),"stationary camera setup did not settle")
    elseif cfg.scene~="still" then
        if cfg.center then
            if not position(cfg.center[1],cfg.center[2],h) then move(cfg.center[1],cfg.center[2],h,1) end
            waitFor(1)
            s.center=sample("center")
            assert(position(cfg.center[1],cfg.center[2],h),"pressure scene center mismatch")
        end
        move(cfg.origin[1],cfg.origin[2],h,1)
        waitFor(1)
        assert(zoom:IsDefaultLayer()==(cfg.scene~="pan"),"unexpected map layer")
    end
    if cfg.warmupPan then
        panTo(cfg.destination[1], cfg.destination[2], h, "warmup-out")
        panTo(cfg.origin[1], cfg.origin[2], h, "warmup-back")
        waitFor(2)
    end
    if cfg.frameBudget and cfg.touchPan then
        s.touchLegs={}
        if cfg.gameDrag then
            local ui=mgr.mapVisual.UIMgr
            assert(not CS.GestureSimulator.IsBusy() and not ui:_IsPrimaryPointerPressed() and not ui.cameraDragNameplateHidden)
            nameplateUI=ui
            previousPointerOverride=rawget(nameplateUI,"_IsPrimaryPointerPressed")
            local readPhysicalPointer=nameplateUI._IsPrimaryPointerPressed
            rawset(nameplateUI,"_IsPrimaryPointerPressed",function(ui) return simulatedPress or readPhysicalPointer(ui) end)
        end
        panTo(cfg.destination[1], cfg.destination[2], h, "warmup-out")
        panTo(cfg.origin[1], cfg.origin[2], h, "warmup-back")
        waitFor(cfg.settleSeconds)
    end
    if cfg.mapScreenshot then
        s.awaitingMapCheck=true
        local deadline=t.realtimeSinceStartup+30
        while not s.mapChecked and t.realtimeSinceStartup<deadline do tick() end
        assert(s.mapChecked,"map screenshot was not confirmed")
        s.awaitingMapCheck=false
        check()
        if cfg.gameDrag then
            assert(s.dragPhotoFrame and s.stillPhotoFrame and not nameplateUI.cameraDragNameplateHidden,"warmup screenshot evidence missing")
            waitFor(2)
        end
    end
    if cfg.cpuFrequency then
        local ok,anchor=pcall(frequencyAnchor)
        if ok then s.frequencyAnchors={before=anchor} end
    end
    s.capturedAtUnix=os.time()
    if s.raw then
        assert(not prof.enableBinaryLog and (prof.logFile or "")=="","binary capture busy")
        s.startAttempted=true
        s.rawStartFrame=t.frameCount
        CS.AOE.ProfilerUtil.StartUnattendedRawLog(s.raw)
        s.recording=true
        tick()
        tick()
    end
    if cfg.scene=="still" then
        mark("still")
        local deadline=t.realtimeSinceStartup+4
        repeat
            assert(position(stillX,stillY,stillSize),"stationary camera moved")
            tick()
        until (cfg.stillFrames and #s.frameMs>=cfg.stillFrames) or (not cfg.stillFrames and t.realtimeSinceStartup>=deadline)
        assert(position(stillX,stillY,stillSize),"stationary camera moved at end")
    elseif cfg.scene=="zoom" then
        for cycle=1,(cfg.zoomCycles or 1) do
            local prefix=cfg.fullZoom and ("cycle-"..cycle.."-") or ""
            assert(position(cfg.origin[1],cfg.origin[2],h),"zoom origin mismatch")
            mark(prefix.."out")
            scale(high)
            assert(not zoom:IsDefaultLayer(),"zoom did not enter icon layer")
            mark(prefix.."back")
            scale(h)
            assert(zoom:IsDefaultLayer() and position(cfg.origin[1],cfg.origin[2],h),"zoom did not return to origin")
        end
    else
        for cycle=1,(cfg.panCycles or 1) do
            local prefix=(cfg.panCycles or 1)>1 and ("round-"..cycle.."-") or ""
            mark(prefix.."out")
            panTo(cfg.destination[1],cfg.destination[2],h,prefix.."out")
            assert(zoom:IsDefaultLayer()==(cfg.scene=="pan-normal"),"unexpected pan layer")
            mark(prefix.."back")
            panTo(cfg.origin[1],cfg.origin[2],h,prefix.."back")
            assert(zoom:IsDefaultLayer()==(cfg.scene=="pan-normal"),"unexpected pan layer")
        end
    end
    if cfg.settleSeconds then
        mark("settle")
        waitFor(cfg.settleSeconds)
        assert(position(cfg.origin[1],cfg.origin[2],h),"camera moved during settle")
        if cfg.touchPan then
            s.nameplatesRestoredAfterSettle = not mgr.mapVisual.UIMgr.cameraDragNameplateHidden
            assert(s.nameplatesRestoredAfterSettle,"nameplates remained hidden after release")
        end
    end
    mark("end")
    if s.recording or cfg.frameBudget then tick(); tick() end
end
AsyncBinded(s,function()
    local ok,err=xpcall(capture,debug.traceback)
    if not ok then s.error=tostring(err) end
    local function restore(key,fn)
        local success,reason=pcall(fn)
        if not success then s[key]=tostring(reason) end
    end
    restore("stopError",function()
        if s.startAttempted then
            assert(prof.logFile==s.raw,"cannot stop another recording")
            CS.AOE.ProfilerUtil.StopUnattendedRawLog()
            prof.enabled=s.before.profiler
        end
    end)
    s.recording=false
    if s.frequencyAnchors then
        local ok,anchor=pcall(frequencyAnchor)
        if ok then s.frequencyAnchors.after=anchor end
    end
    if nameplateUI then
        rawset(nameplateUI,"_IsPrimaryPointerPressed",previousPointerOverride)
        if nameplateUI.cameraDragNameplateHidden then nameplateUI:_TryStartNameplateRestoreAfterPointerRelease() end
    end
    if s.budgetBefore then
        restore("budgetError",function()
            budgetUtil.Configure(s.budgetBefore)
            s.budgetRestored = budgetUtil.GetConfig()
            for key,value in pairs(s.budgetBefore) do assert(s.budgetRestored[key] == value, key) end
        end)
    end
    restore("powerError",function()
        power:SetPowerSavingMode(s.before.power)
        assert(power:IsPowerSavingModeOpen()==s.before.power)
    end)
    restore("cameraError",function()
        if cfg.scene~="still" or s.repositioned then
            assert(mgr.outsideMap.IsInOutside)
            move(x0,y0,s.before.size,1,true)
        end
        assert(position(x0,y0,s.before.size))
    end)
    s.running=false
    s.success=ok and not s.stopError and not s.powerError and not s.cameraError and not s.budgetError
    if cfg.gameDrag and s.raw and s.mapChecked then
        local file=io.open(s.raw..".done","w")
        if file then file:write(s.id); file:close() end
    end
end)
return s.id
