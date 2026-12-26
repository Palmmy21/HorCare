/**
 * The RouterOS script HorCare installs on a MikroTik (RouterOS 7.19+), and the one line the owner pastes to install it.
 *
 * The script calls HorCare, never the other way round. Each call sends what the router sees and gets the wanted state
 * back as JSON; the script then adds or removes its OWN entries only (every one carries a "horcare" name or comment).
 * Nothing in an answer is ever run as code. When the router is removed in HorCare, it cleans all of that up itself.
 */

/** A RouterOS string literal. */
export function rosString(s: string): string {
    return `"${s.replace(/[\\"$?]/g, c => `\\${c}`).replace(/\r?\n/g, '\\r\\n').replace(/\t/g, '\\t')}"`;
}

export function agentSource(url: string, token: string): string {
    return `# HorCare network agent. Remove the router in HorCare to uninstall.
:local url ${rosString(url)}
:local token ${rosString(token)}
:if ([:len [/system script job find where script="horcare"]] > 1) do={ :return "" }
:local started [/system resource get uptime]
:local again true
:while ($again) do={
  :set again false
  :local wait 60
  :onerror err in={
    :local res [/system resource get]
    # the port the internet comes in on
    :local wan ""
    :foreach r in=[/ip route find where dst-address=0.0.0.0/0 active] do={
      :local g [:tostr [/ip route get $r immediate-gw]]
      :local p [:find $g "%"]
      :if ([:typeof $p] = "num") do={ :set g [:pick $g ($p + 1) [:len $g]] }
      :if ($wan = "") do={ :set wan $g }
    }
    :local rx 0; :local tx 0
    :if ([:len [/interface find where name=$wan]] > 0) do={
      :local w [/interface get [find where name=$wan]]
      :set rx ($w->"rx-byte"); :set tx ($w->"tx-byte")
    }
    # who is here now: seen by the bridge, by Wi-Fi, or answering on the network
    :local on [:toarray ""]; :local sig [:toarray ""]; :local ssid [:toarray ""]
    :foreach h in=[/interface bridge host print as-value where !local] do={ :set ($on->[:tostr ($h->"mac-address")]) true }
    :onerror e in={
      :foreach h in=[/interface wifi registration-table print as-value] do={
        :local m [:tostr ($h->"mac-address")]
        :set ($on->$m) true; :set ($sig->$m) ($h->"signal"); :set ($ssid->$m) ($h->"ssid")
      }
    } do={}
    :local kid [:toarray ""]
    :foreach k in=[/ip kid-control device find] do={
      :onerror e in={
        :local v [/ip kid-control device get $k]
        :local m [:tostr ($v->"mac-address")]
        :set ($kid->$m) $v
        :if (($v->"idle-time") < 5m && (($v->"bytes-up") > 0)) do={ :set ($on->$m) true }
      } do={}
    }
    :local host [:toarray ""]; :local addr [:toarray ""]; :local port [:toarray ""]
    :foreach l in=[/ip dhcp-server lease print as-value where status=bound] do={
      :local m [:tostr ($l->"mac-address")]
      :set ($host->$m) ($l->"host-name"); :set ($addr->$m) [:tostr ($l->"address")]
    }
    :foreach a in=[/ip arp print as-value where complete] do={
      :local m [:tostr ($a->"mac-address")]
      :if (($a->"interface") != $wan) do={
        :set ($addr->$m) [:tostr ($a->"address")]; :set ($port->$m) ($a->"interface")
        :if (($a->"status") = "reachable" || ($a->"status") = "delay" || ($a->"status") = "probe") do={ :set ($on->$m) true }
      }
    }
    :local list [:toarray ""]; :local n 0
    :foreach m,ip in=$addr do={
      :if (($on->$m) = true) do={
        :set n ($n + 1)
        :if ($n <= 500) do={
          :local k ($kid->$m)
          :local idle -1
          :if ([:typeof ($k->"idle-time")] = "time") do={ :set idle [:tonum ($k->"idle-time")] }
          :set ($list->($n - 1)) {$m;$ip;($host->$m);($port->$m);($k->"bytes-down");($k->"bytes-up");($k->"rate-down");($k->"rate-up");$idle;($sig->$m);($ssid->$m)}
        }
      }
    }
    :local fast [/ip firewall filter find where action=fasttrack-connection !disabled !dynamic]
    :local out [:serialize to=json value={"v"=1;"ver"=($res->"version");"board"=($res->"board-name");"up"=[:tonum ($res->"uptime")];"cpu"=($res->"cpu-load");"mf"=($res->"free-memory");"mt"=($res->"total-memory");"wi"=$wan;"wr"=$rx;"wt"=$tx;"ft"=([:len $fast] > 0);"n"=$n;"d"=$list}]
    :local ans [/tool fetch url=$url check-certificate=yes http-method=post http-data=$out http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") output=user as-value]
    :local do [:deserialize from=json value=($ans->"data")]

    :if (($do->"bye") = true) do={
      /ip firewall filter remove [find where comment~"^horcare:"]
      :onerror e in={ /ipv6 firewall filter remove [find where comment~"^horcare:"] } do={}
      /ip firewall address-list remove [find where list="horcare-slow"]
      /queue simple remove [find where comment~"^horcare "]
      /ip kid-control remove [find where name="horcare"]
      /system scheduler remove [find where name="horcare"]
      /system script remove [find where name="horcare"]
      :log info "HorCare: removed"
      :return ""
    }
    :if (($do->"ok") = true) do={
      :set wait ($do->"i")
      # blocked devices: one drop rule each, above everything else
      :local want [:toarray ""]; :local have [:toarray ""]
      :foreach m in=($do->"b") do={ :set ($want->$m) true }
      :foreach r in=[/ip firewall filter find where comment~"^horcare:b:"] do={
        :local m [:pick [/ip firewall filter get $r comment] 10 27]
        :if (($want->$m) = true && ($have->$m) != true) do={ :set ($have->$m) true } else={ /ip firewall filter remove $r }
      }
      :foreach m in=($do->"b") do={
        :if (($have->$m) != true) do={
          :local r [/ip firewall filter add chain=forward action=drop src-mac-address=$m comment=("horcare:b:" . $m)]
          :local top [/ip firewall filter find where !dynamic]
          :if (($top->0) != $r) do={ /ip firewall filter move $r destination=($top->0) }
          :log info ("HorCare: blocked " . $m)
          :local ip ($addr->$m)
          :if ([:len $ip] > 0) do={ :onerror e in={ /ip firewall connection remove [find where src-address~("^" . $ip . "(:|\\$)")] } do={} }
        }
      }
      :onerror e in={
        :local have6 [:toarray ""]
        :foreach r in=[/ipv6 firewall filter find where comment~"^horcare:b:"] do={
          :local m [:pick [/ipv6 firewall filter get $r comment] 10 27]
          :if (($want->$m) = true && ($have6->$m) != true) do={ :set ($have6->$m) true } else={ /ipv6 firewall filter remove $r }
        }
        :foreach m in=($do->"b") do={
          :if (($have6->$m) != true) do={
            :local r [/ipv6 firewall filter add chain=forward action=drop src-mac-address=$m comment=("horcare:b:" . $m)]
            :local top [/ipv6 firewall filter find where !dynamic]
            :if (($top->0) != $r) do={ /ipv6 firewall filter move $r destination=($top->0) }
          }
        }
      } do={}
      # speed limits; the comment holds what was asked for, because the router prints 256000 back as 256k
      :local wantq [:toarray ""]
      :foreach q in=($do->"q") do={ :set ($wantq->("horcare-" . ($q->0))) $q }
      :foreach r in=[/queue simple find where comment~"^horcare "] do={
        :local name [/queue simple get $r name]
        :local q ($wantq->$name)
        :if ([:typeof $q] = "array") do={
          :local spec ("horcare " . [:tostr ($q->1)] . " " . [:tostr ($q->2)])
          :if ([/queue simple get $r comment] != $spec) do={ /queue simple set $r target=($q->1) max-limit=($q->2) comment=$spec }
          :set ($wantq->$name) false
        } else={ /queue simple remove $r }
      }
      :local top [/queue simple find where !dynamic]
      :foreach name,q in=$wantq do={
        :if ([:typeof $q] = "array") do={
          :local spec ("horcare " . [:tostr ($q->1)] . " " . [:tostr ($q->2)])
          :if ([:len $top] > 0) do={
            /queue simple add name=$name target=($q->1) max-limit=($q->2) comment=$spec place-before=($top->0)
          } else={
            :set top [:toarray [/queue simple add name=$name target=($q->1) max-limit=($q->2) comment=$spec]]
          }
        }
      }
      # FastTrack skips queues and counters: these addresses stay out of it
      :local wants [:toarray ""]
      :foreach a in=($do->"s") do={ :set ($wants->[:tostr $a]) true }
      :foreach r in=[/ip firewall address-list find where list="horcare-slow"] do={
        :local a [:tostr [/ip firewall address-list get $r address]]
        :if (($wants->$a) = true) do={ :set ($wants->$a) false } else={ /ip firewall address-list remove $r }
      }
      :foreach a,v in=$wants do={ :if ($v = true) do={ /ip firewall address-list add list=horcare-slow address=$a comment=horcare } }
      :local skip [/ip firewall filter find where comment="horcare:slow"]
      :if ([:len ($do->"s")] > 0 && [:len $fast] > 0) do={
        :if ([:len $skip] = 0) do={
          /ip firewall filter add chain=forward action=accept connection-state=established,related src-address-list=horcare-slow comment="horcare:slow" place-before=($fast->0)
          /ip firewall filter add chain=forward action=accept connection-state=established,related dst-address-list=horcare-slow comment="horcare:slow" place-before=($fast->0)
        }
      } else={ :if ([:len $skip] > 0) do={ /ip firewall filter remove $skip } }
      :if (($do->"reboot") = true) do={
        :log warning "HorCare: restart requested"
        :delay 2s
        /system reboot
      }
    }
  } do={ :log warning ("HorCare: " . $err) }
  :if ($wait < 60 && ([/system resource get uptime] - $started + [:totime $wait]) < 58s) do={
    :delay [:totime $wait]
    :set again true
  }
}`;
}

/** What the pasted line downloads and imports. Safe to run again: it replaces an earlier install. */
export function installScript(url: string, token: string): string {
    return `# HorCare
:local ver [/system resource get version]
:local dot [:find $ver "."]
:local major [:tonum [:pick $ver 0 $dot]]
:local rest [:pick $ver ($dot + 1) [:len $ver]]
:local minor ""
:local i 0
:while ($i < [:len $rest] && [:pick $rest $i] ~ "[0-9]") do={ :set minor ($minor . [:pick $rest $i]); :set i ($i + 1) }
:if ($major < 7 || ($major = 7 && [:tonum $minor] < 19)) do={ :error "HorCare: please update RouterOS to 7.19 or newer first (System > Packages > Check For Updates)" }
/system scheduler remove [find where name="horcare"]
/system script remove [find where name="horcare"]
/system script add name=horcare policy=read,write,test,policy,reboot comment="HorCare" source=${rosString(agentSource(url, token))}
/system scheduler add name=horcare interval=1m start-time=startup policy=read,write,test,policy,reboot comment="HorCare" on-event="/system script run horcare"
:if ([:len [/ip kid-control find where name="horcare"]] = 0) do={ /ip kid-control add name=horcare }
:execute "/system script run horcare"
:put "HorCare: installed. Go back to HorCare, this router shows up there within a minute."
`;
}

/** The one line the owner pastes into the MikroTik terminal. */
export function installCommand(url: string, code: string): string {
    return `/tool fetch url="${url}" http-header-field="X-HorCare-Code: ${code}" check-certificate=yes dst-path=horcare.rsc; /import horcare.rsc; /file remove horcare.rsc`;
}
