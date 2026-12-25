$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$utf=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=$utf
$request=([Console]::OpenStandardInput() | ForEach-Object {[IO.StreamReader]::new($_,$utf).ReadToEnd()}) | ConvertFrom-Json

function Get-Target {
    $matchesForPath=@(Get-Process -Name ([Management.Automation.WildcardPattern]::Escape([IO.Path]::GetFileNameWithoutExtension($request.path))) -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path -and [IO.Path]::GetFullPath($_.Path) -ceq $request.path })
    if ($matchesForPath.Count -ne 1) {throw 'APP_UNAVAILABLE'}
    $target=$matchesForPath[0]
    $key=[string]$target.Id+'-'+$target.StartTime.ToFileTimeUtc()+'-'+$target.MainWindowHandle
    if ($request.target -and $key -cne $request.target) {throw 'STALE_CONTROL'}
    @{process=$target;key=$key}
}

function Get-Controls($target) {
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $walker=[Windows.Automation.TreeWalker]::ControlViewWalker
    $window=[Windows.Automation.AutomationElement]::FromHandle($target.process.MainWindowHandle)
    $queue=[Collections.Generic.Queue[object]]::new()
    $queue.Enqueue($window)
    $count=0
    while ($queue.Count -gt 0 -and $count -lt 100) {
        $el=$queue.Dequeue()
        $count++
        $c=$el.Current
        if ($c.ProcessId -ne $target.process.Id -or $c.IsPassword -or $c.IsOffscreen) {continue}
        $child=$walker.GetFirstChild($el)
        while ($child -and ($queue.Count+$count) -lt 100) {
            $queue.Enqueue($child)
            $child=$walker.GetNextSibling($child)
        }
        $inv=$null
        $val=$null
        $press=$c.IsEnabled -and $el.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$inv)
        $set=$c.IsEnabled -and $c.ControlType -eq [Windows.Automation.ControlType]::Edit -and
            $el.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$val) -and !$val.Current.IsReadOnly
        $role=$c.ControlType.ProgrammaticName.Substring(12)
        # Unknown custom panes can expose masked text as their accessibility name.
        if ($role -notin 'Window','Button','Hyperlink','Edit','Text','CheckBox','RadioButton','MenuItem','TabItem','ListItem','ComboBox') {continue}
        $name=[string]$c.Name
        $label=$name.Substring(0,[Math]::Min(120,$name.Length))
        $id=($el.GetRuntimeId() -join '.')+'|'+$c.AutomationId+'|'+$role+'|'+$name
        $sha=[Security.Cryptography.SHA256]::Create()
        try { $key=[Convert]::ToBase64String($sha.ComputeHash($utf.GetBytes($id))) } finally { $sha.Dispose() }
        if ($request.op -eq 'inspect') {
            $item=@{key=$key;label=$label;role=$role;press=$press;set=$set}
            if ($set -and $c.IsPassword -eq $false) {
                $value=[string]$val.Current.Value
                $item.value=$value.Substring(0,[Math]::Min(160,$value.Length))
            }
            $item
        } elseif ($key -ceq $request.control) {
            if ($el.Current.IsPassword -or $el.Current.ProcessId -ne $target.process.Id) {throw 'STALE_CONTROL'}
            if ($request.op -eq 'press' -and $press) { $inv.Invoke();return $true }
            if ($request.op -eq 'set' -and $set) { $val.SetValue([string]$request.text);return $true }
            throw 'STALE_CONTROL'
        }
    }
}

function Invoke-App {
    if ($request.op -eq 'launch') {
        Start-Process -FilePath $request.path -WorkingDirectory ([IO.Path]::GetDirectoryName($request.path))
        return @{launched=$true}
    }
    $target=Get-Target
    switch ($request.op) {
        'focus' {
            Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
            [Windows.Automation.AutomationElement]::FromHandle($target.process.MainWindowHandle).SetFocus()
            return @{focused=$true}
        }
        'close' {
            if (!$target.process.CloseMainWindow()) {throw 'APP_UNAVAILABLE'}
            return @{closeRequested=$true}
        }
        'inspect' {return @{target=$target.key;items=@(Get-Controls $target)}}
        {$_ -in 'press','set'} {
            if (!$request.target -or !$request.control -or !(Get-Controls $target)) {throw 'STALE_CONTROL'}
            return @{performed=$true}
        }
        default {throw 'APP_UNAVAILABLE'}
    }
}
Invoke-App | ConvertTo-Json -Compress -Depth 5
