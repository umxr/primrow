#!/usr/bin/env bash
# Keeps the data of a server that runs Primrow with Docker Compose. See docs/self-hosting.md.
#   scripts/server.sh copy               Save the database in ~/primrow-copies
#   scripts/server.sh restore <file>     Replace the database with a copy
#   scripts/server.sh update [version]   Save the database, and start the newest version of Primrow
#   scripts/server.sh stores             Show the state of each store, with the problems first
#   scripts/server.sh stop-store <ID>    Stop Primrow for one store only. Its theme then shows its own products
#   scripts/server.sh start-store <ID>   Start Primrow for this store again
#   scripts/server.sh set-plan <ID> <name> <products> <searches>   Tell a store its maximums. They stop nothing
#   scripts/server.sh remove-plan <ID>   The store has no maximum again
#   scripts/server.sh watch              Tell each new problem of a store one time. For cron, every 5 minutes
#   scripts/server.sh answers            Tell AWS that Primrow answers at its address. For cron, each minute
#   scripts/server.sh release            Update to the version that GitHub Actions wrote into AWS. For cron, each minute
#   scripts/server.sh app                Take the app that infra/store/add-app.sh sent. For cron, each minute
# Only after an update that did not end:
#   scripts/server.sh back               Bring back the old version and its data from before the update
#   scripts/server.sh keep               Keep the present version and the present data
set -euo pipefail

copies="${PRIMROW_COPIES:-$HOME/primrow-copies}"
# This file is there from a new copy until S3 and CloudWatch accepted all of it.
unsent="$copies/.unsent"
KEPT=14
# The addresses of the last copies that S3 accepted. The disk needs only the newest ones of these.
sent="$copies/.sent"
KEPT_SENT=3
# The migration of a large database needs some minutes.
WAIT="${PRIMROW_WAIT:-600}"

stop() {
  echo "$1" >&2
  exit 1
}
database() { docker compose exec -T postgres "$@"; }
sql() { database psql -U primrow -d postgres -qAtc "$1"; }
exists() {
  local count
  count="$(sql "select count(*) from pg_database where datname = '$1'")" || stop "PostgreSQL does not answer"
  [ "$count" = 1 ]
}
remove() { database dropdb -U primrow --if-exists --force "$1" 2>/dev/null; }
# PostgreSQL does not copy or rename a database that a person uses at the same time.
disconnect() { sql "select pg_terminate_backend(pid) from pg_stat_activity where datname = 'primrow'" >/dev/null; }
is_good() { database pg_restore --file=/dev/null <"$1"; }
start_database() { docker compose up --detach --wait --no-build postgres; }
# When the time ends, Docker Compose 5.5 sometimes reports a success. So this examines each service, but
# not the containers of `docker compose run`. It prints each one that does not operate.
start() {
  local services
  docker compose up --detach --wait --wait-timeout "$WAIT" "$@" &&
    services="$(docker compose ps --all --orphans=false --format '{{.Label "com.docker.compose.oneoff"}} {{.Service}} {{.State}} {{.Health}}')" &&
    ! sed -n 's/^False //p' <<<"$services" | grep -vE '^[^ ]+ running (healthy)?$' >&2
}

# Old data does not tell if a merchant removed the app and came back since then, and Shopify can still send
# the messages about this uninstall. With the present as the time of each opening, they are too old for the
# server, and it deletes no store of this data. A later uninstall is newer, and operates as always. This gives
# no access back to the people of a merchant who left: only an opening of the app does.
keep_stores() {
  database psql -U primrow -d "$1" -qv ON_ERROR_STOP=1 -c "do \$\$ begin
    update shopify_installation set opened_at = now();
  exception when undefined_table then null; end \$\$"
}

# The database $1 has older data, and gets the name primrow. The present one goes away if $copy has its data. If not, it
# stays with the name primrow_replaced. The indexes can have newer products than the database, so the
# server must make them again.
replace_database() {
  local aside=primrow_discard
  if [ -z "$copy" ]; then aside=primrow_replaced; fi
  docker compose stop server opensearch &&
    docker compose run --rm --no-deps -T --entrypoint sh opensearch -c 'rm -rf /usr/share/opensearch/data/*' </dev/null &&
    keep_stores "$1" && remove primrow_discard && disconnect &&
    # Both names change, or none of them.
    sql "alter database primrow rename to $aside; alter database $1 rename to primrow" || return 1
  if [ "$aside" = primrow_replaced ]; then
    echo "The data from before stays in PostgreSQL with the name primrow_replaced"
  fi
  remove primrow_discard
}
# No command deletes this database, because no copy has its data.
refuse_replaced() {
  if exists primrow_replaced; then
    stop "PostgreSQL has a database primrow_replaced, which is in no copy. Save or delete it first, as docs/self-hosting.md tells. This command changed nothing. If the server does not answer, start it with: docker compose up --detach"
  fi
}

# Writes the name of the new copy into $copy. The other commands ask for its result, and Bash then does
# not stop at an error in here, so each command tells its own.
save() {
  local new
  new="$copies/$(date +%F-%H%M%S).dump"
  # Only a complete copy gets its last name.
  if ! (umask 077 && mkdir -p "$copies" && database pg_dump -U primrow --format=custom primrow >"$new.part") ||
    ! is_good "$new.part" || ! mv "$new.part" "$new"; then
    rm -f "$new.part"
    echo "The database is not saved" >&2
    return 1
  fi
  copy="$new"
  echo "Saved $copy"
}
disk_free() { df -P "$copies" | awk 'NR == 2 { print 100 - $5 }'; }
# Prints the place that each copy in the present bucket has or had on this server.
sent_copies() {
  local address bucket
  bucket="$(setting COPIES_URL)"
  if [ -z "$bucket" ] || [ ! -e "$sent" ]; then return; fi
  while read -r address; do
    if [ "$bucket$(basename "$address")" = "$address" ]; then printf '%s\n' "$copies/$(basename "$address")"; fi
  done <"$sent"
}
# The names have the date, so their order is the order of the time. The newest one is the first here. The
# ones that are only in S3 also count. Without them, an old copy that S3 refused would stay here for ever.
# While S3 refuses the copies, they do not count, because the clock can be wrong.
copies_by_age() {
  {
    printf '%s\n' "$copies"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9].dump
    if [ ! -e "$unsent" ]; then sent_copies; fi
  } | sort -ru
}
# Keeps the newest 14 copies. While S3 refuses them, the only ones are here, so this keeps up to 28. But a
# full disk stops PostgreSQL, so the ones after the first 14 also go when less than 20% of it is free.
remove_old_copies() {
  local old extra
  old="$(copies_by_age | tail -n "+$((KEPT + 1))" | sort)"
  if [ -z "$old" ]; then return; fi
  extra="$(wc -l <<<"$old")"
  while read -r old; do
    if [ -e "$unsent" ] && [ "$extra" -le "$KEPT" ] && [ "$(disk_free)" -ge 20 ]; then return; fi
    # The clock can be wrong, and a person can go back to the oldest copy.
    if [ "$old" = "$copy" ] || [ "$old" -ef "$file" ]; then continue; fi
    rm -f "$old" || true
    extra=$((extra - 1))
  done <<<"$old"
}
remove_sent_copies() {
  local names old
  names="$(sent_copies)"
  while read -r old; do
    # The clock can be wrong, and the newest data must stay here.
    if [ "$old" != "$copy" ] && grep -qxF "$old" <<<"$names"; then rm -f "$old"; fi
  done <<<"$(copies_by_age | tail -n "+$((KEPT_SENT + 1))")"
}

setting() { if [ -e .env ]; then sed -n "s/^$1=//p" .env | tail -n 1; fi; }
# Each user of a computer can read the words of a command, so the key does not go there. Not `--retry`,
# because curl 8.14.1 then reports a failure as a success. The answer goes into the file $answer.
aws() {
  local status
  for _ in 1 2 3; do
    status="$(printf 'user = "%s"\n' "$(setting COPIES_KEY)" |
      curl --fail --silent --show-error --output "${answer:-/dev/null}" --write-out '%{http_code}' --connect-timeout 20 \
        --max-time 3600 --config - --aws-sigv4 aws:amz "$@")" && {
      # The trap of a release uses this. See `explain`.
      if [ "$status" = 200 ]; then return 0; fi
      # For curl, an answer that only gives a different address is a success.
      echo "AWS answered with the status $status" >&2
    }
    sleep 5
  done
  return 1
}
# Sends the number $3 with the name $1 and the unit $2 to CloudWatch. Without this signal, the owner of the
# server gets an alert. See infra/store/README.md.
signal() {
  local metrics
  metrics="$(setting METRICS_URL)"
  if [ -z "$metrics" ]; then return; fi
  aws --max-time 60 --data "Action=PutMetricData&Version=2010-08-01&Namespace=Primrow&MetricData.member.1.MetricName=$1&MetricData.member.1.Dimensions.member.1.Name=Server&MetricData.member.1.Dimensions.member.1.Value=$(setting PRIMROW_DOMAIN)&MetricData.member.1.Unit=$2&MetricData.member.1.Value=$3" "$metrics" ||
    stop "The signal for the alert is not sent"
}

# Sends the copy to S3, and tells how much of the disk is free.
send() {
  local bucket checksum
  bucket="$(setting COPIES_URL)"
  if [ -n "$bucket" ]; then
    # S3 refuses a file that changed on its way.
    checksum="$(openssl dgst -sha256 -r "$copy" | cut -d' ' -f1)"
    # With a wrong clock, S3 can have an older copy with this name. It must not count as the new one.
    if [ -e "$sent" ]; then
      { grep -vxF "$bucket$(basename "$copy")" "$sent" || true; } >"$sent.part"
      mv "$sent.part" "$sent"
    fi
    aws --header "x-amz-content-sha256: $checksum" --upload-file "$copy" "$bucket$(basename "$copy")" ||
      stop "The copy is not in $bucket"
    { tail -n "$((KEPT - 1))" "$sent" 2>/dev/null || true; echo "$bucket$(basename "$copy")"; } >"$sent.part"
    mv "$sent.part" "$sent"
    echo "Sent it to $bucket"
  fi
  signal DiskFree Percent "$(disk_free)"
}

# Sends all news in the file $1 to SNS, which makes emails from it. SNS accepts 256 KB in one message, and
# most news is one short email. A part goes away only after SNS accepted it. The file with the other parts
# is there before that, because a full disk would else send the same part again and again.
send_news() {
  local lines
  while [ -s "$1" ]; do
    { lines="$(LC_ALL=C awk '{ size += length($0) + 1 } NR > 1 && size > 100000 { exit } { count = NR } END { print count }' "$1")" &&
      head -n "$lines" "$1" >"$1.part" &&
      printf '\nTo see all stores, use this command on the server: sudo /opt/primrow/scripts/server.sh stores\n' >>"$1.part" &&
      tail -n "+$((lines + 1))" "$1" >"$1.rest"; } || stop "The disk cannot keep the news about the stores"
    # curl reads the message from the file, because Linux refuses an argument with more than 128 KB.
    aws --max-time 60 --data "Action=Publish&Version=2010-03-31" --data-urlencode "TopicArn=$(setting ALERTS_TOPIC)" \
      --data-urlencode "Subject=Primrow: news about your stores" --data-urlencode "Message@$1.part" "$(setting ALERTS_URL)" ||
      stop "The alert is not sent. The next check sends it again."
    mv "$1.rest" "$1"
  done
}

# This uses the name, the certificate and Caddy, as a shopper does.
answers() {
  curl --fail --silent --show-error --output /dev/null --max-time 20 "https://$(setting PRIMROW_DOMAIN)/readyz" ||
    stop "Primrow does not answer at its address"
  signal Answers Count 1
}

# The file $memory has what the checks found, so that the same problem gives one message. It goes forward
# also when SNS refuses the message. If not, the next check takes the time without a new memory for a stop
# of the server. The news waits in $memory.outbox until SNS accepts it, and there is no signal before that.
# The news is there before the new memory, so a stop between the two sends it two times, but never loses it.
# Cron sends or logs the text that this prints. All files have only the IDs of the stores.
watch() {
  local memory report next news
  memory="$(git rev-parse --git-path primrow-stores)"
  # macOS has no flock. A check stops itself after one minute.
  if command -v flock >/dev/null; then
    exec 8>"$memory.lock"
    flock --nonblock 8 || stop "The last check of the stores did not end"
  fi
  touch "$memory" "$memory.outbox"
  # Not directly into a file, because a full disk would then cut the news.
  report="$(docker compose exec -T server node apps/server/src/stores.ts --alert <"$memory")" ||
    stop "The state of the stores is not known. The cause is above."
  next="${report%%$'\n'*}"
  news="${report#"$next"}" news="${news#$'\n'}"
  printf '%s\n' "$next" >"$memory.new" || stop "The disk cannot keep the state of the stores"
  if [ -n "$news" ]; then
    echo "$news"
    if [ -n "$(setting ALERTS_TOPIC)" ]; then
      { cat "$memory.outbox" && printf '%s\n' "$news"; } >"$memory.outbox.new" || stop "The disk cannot keep the news about the stores"
      mv "$memory.outbox.new" "$memory.outbox"
    fi
  fi
  mv "$memory.new" "$memory"
  if [ -n "$(setting ALERTS_TOPIC)" ]; then send_news "$memory.outbox"; fi
  signal StoresChecked Count 1
}

# The two parameters in AWS are the request of GitHub and the result of this server.
parameter() { # GetParameter or PutParameter, name, more JSON
  aws --max-time 20 --header "X-Amz-Target: AmazonSSM.$1" --header "Content-Type: application/x-amz-json-1.1" \
    --data "{\"Name\":\"/$(setting RELEASES_NAME)/$2\"${3:-}}" "$(setting RELEASES_URL)"
}
# All people can read this in the log of GitHub, so it has only the texts of this file.
tell_github() {
  # A full disk refuses the text for the log, but GitHub must know the result.
  echo "Release $request: $1" || true
  parameter PutParameter result ",\"Value\":\"$request $1\",\"Overwrite\":true" ||
    stop "AWS does not know the result of the release"
  if [ "$1" != started ]; then ended=yes; fi
}
# Prints why this server must not do the request, or nothing.
refusal() { # commit, time
  local age clock
  clock="$(date -u +%H%M)"
  if [ -e "$state" ]; then
    echo "An earlier update did not end. A person must select the data on the server."
  # infra/store/protect.sh lets Ubuntu restart at 04:00, and a slow update needs more than 30 minutes.
  elif [ "$clock" -ge 0300 ] && [ "$clock" -lt 0430 ]; then
    echo "Ubuntu can restart the server at 04:00 UTC. Start the release again after 04:30 UTC."
  elif ! git fetch --quiet origin; then
    echo "The server cannot get the version from GitHub."
  elif ! git merge-base --is-ancestor "$1" origin/main; then
    echo "The version is not in the branch main."
  # An older version writes wrong data into a newer database.
  elif ! git merge-base --is-ancestor HEAD "$1"; then
    echo "The server has a newer version, or one that is not in the branch main."
  else
    # The last check, because `git fetch` can be slow. infra/store/release.sh waits 3 minutes longer than
    # this, so nothing starts after GitHub reported a failure.
    age=$(($(date +%s) - $2))
    if [ "$age" -gt 600 ] || [ "$age" -lt -60 ]; then
      echo "The approval is older than 10 minutes, or the clock of the server is wrong."
    fi
  fi
}
# GitHub has no access to this server. It writes the commit that the owner approved, and the time, into AWS.
# This does each request one time, because a bad version stays bad until a person looks at it.
release() {
  local memory answer reason
  if [ -z "$(setting RELEASES_URL)" ]; then return; fi
  memory="$(git rev-parse --git-path primrow-release)"
  answer="$(mktemp)"
  parameter GetParameter request || {
    rm "$answer"
    stop "The server cannot ask AWS for a release"
  }
  request="$(sed -nE 's/.*"Value": ?"([0-9a-f]{40} [0-9]{10})".*/\1/p' "$answer")"
  rm "$answer"
  answer=""
  if [ -z "$request" ]; then return; fi
  # A different command can change all that this examines, so it has the lock from here to the end. If that
  # command still runs, the next minute tries again.
  if command -v flock >/dev/null; then
    lock
    flock --nonblock 9 || return 0
  fi
  if [ "$request" = "$(cat "$memory" 2>/dev/null)" ]; then return; fi
  # Before all other work, so that nothing can start this request again. A full disk stops the release here.
  echo "$request" >"$memory"
  commit="${request% *}"
  ended=""
  # This can stop at each line, so only the trap knows the result.
  trap 'tell_result "$?"' EXIT

  reason="$(refusal "$commit" "${request#* }")"
  if [ -n "$reason" ]; then
    tell_github "failed: $reason"
    exit 1
  fi
  if [ "$(git rev-parse HEAD)" = "$commit" ]; then
    tell_github "done: The server already has this version."
    return
  fi
  tell_github "started"
  update "$commit"
  exit
}
# shellcheck disable=SC2329 # The trap uses it.
tell_result() { # exit code
  if [ -n "$ended" ]; then return 0; fi
  explain "$1"
  # Not the exit code, because Bash sometimes gives 0 after a signal.
  if [ -e "$state" ]; then
    tell_github "failed: The update stopped in the middle. A person must select the data on the server."
  elif [ "$(git rev-parse HEAD)" = "$commit" ]; then
    tell_github "done: The server has the new version."
  else
    tell_github "failed: The server has the version $(git rev-parse HEAD). The cause is in /var/log/primrow.log on the server."
  fi
}

# The owner sends the app of a merchant as an encrypted parameter, and this deletes it. So the secret is only
# for some minutes in AWS, and the owner needs no terminal on this server. Nothing here can show the secret.
app_message() { # GetParametersByPath or DeleteParameter, the JSON
  aws --max-time 20 --header "X-Amz-Target: AmazonSSM.$1" --header "Content-Type: application/x-amz-json-1.1" \
    --data "$2" "$(setting RELEASES_URL)"
}
# Each message has its own name, so a new one of the owner never takes the place of one that this server read.
# Writes the name and the text of each message into $messages, the oldest first. The text is empty if it is not
# an app. The answer does not go into a file, because a stop of the server would leave the secret there. After
# half of an answer, `aws` asks again, and the half has no "}".
read_messages() {
  messages="$(answer=/dev/fd/3 app_message GetParametersByPath \
    "{\"Path\":\"/$(setting RELEASES_NAME)/app\",\"WithDecryption\":true}" 3>&1 1>&2 |
    tr '{' '\n' | sed -nE '/"Name": ?"[^"]+".*\}/{
      s/.*"Name": ?"([^"]+)".*"Value": ?"([A-Za-z0-9_-]+:[A-Za-z0-9_-]+)".*/\1 \2/;t good
      s/.*"Name": ?"([^"]+)".*/\1 /;:good
      p;}' | sort)" ||
    stop "The server cannot ask AWS for a new app"
}
# The folder $work is empty when no change is open. `old` has the settings from before, and `start` is there from
# the change until Primrow started. If the server stops in the middle, the next minute continues here. After a
# power cut, the disk can have a later step without an earlier one, so each `sync` waits for the disk.
end_change() {
  if [ -e "$work/start" ]; then
    if [ -s "$work/old" ]; then
      # This needs no space on the disk.
      mv "$work/old" .env
      echo "Primrow gets its old settings again"
    fi
    start --no-build server </dev/null || stop "Primrow does not start with its old settings. The next minute tries it again. The cause is above."
  fi
  rm -f "$work"/*
}
take_app() {
  local work messages memory name app
  if [ -z "$(setting RELEASES_URL)" ]; then return; fi
  work="$(git rev-parse --git-path primrow-app)"
  (umask 077 && mkdir -p "$work")
  if [ -z "$(ls "$work")" ]; then
    # The first start of a new server possibly still runs, and a second one would disturb it.
    if [ "$(docker compose ps --format '{{.Health}}' server)" != healthy ]; then return; fi
    read_messages
    if [ -z "$messages" ]; then return; fi
  fi
  if command -v flock >/dev/null; then
    lock
    flock --nonblock 9 || return 0
  fi
  if [ -e "$state" ]; then return; fi
  if [ -n "$(ls "$work")" ]; then
    end_change
    echo "The start with a new app stopped in the middle. Primrow operates again. If add-app.sh reports an error, use it again."
    return
  fi
  # A different command possibly took a message before this one got the lock.
  read_messages
  # This tries each message one time, because a bad app stays bad.
  memory="$(git rev-parse --git-path primrow-apps)"
  while read -r name app; do
    if [ -z "$name" ]; then continue; fi
    if ! grep -qxF "$name" "$memory" 2>/dev/null; then
      add_app
    # AWS did not delete it at first.
    elif [ -z "$app" ] || [[ ",$(setting SHOPIFY_APPS)," != *",$app,"* ]]; then
      continue
    fi
    if ! app_message DeleteParameter "{\"Name\":\"$name\"}"; then
      read_messages
      # The owner possibly took it back during the start.
      if grep -qF "$name " <<<"$messages "; then stop "Primrow has the app ${app%%:*}, but AWS did not delete the message"; fi
    fi
    echo "Primrow has the app ${app%%:*}"
  done <<<"$messages"
}
add_app() {
  local id="${app%%:*}" rest part apps="" is_known="" key
  if [ -z "$app" ]; then
    echo "$name" >>"$memory"
    stop "The message from the owner is not an app. Nothing changed."
  fi
  rest="$(setting SHOPIFY_APPS),"
  while [ -n "$rest" ]; do
    part="${rest%%,*}" rest="${rest#*,}"
    if [ "${part%%:*}" = "$id" ]; then part="$app" is_known=yes; fi
    if [ -n "$part" ]; then apps="$apps,$part"; fi
  done
  if [ -z "$is_known" ]; then apps="$apps,$app"; fi
  key="$(setting ENCRYPTION_KEY)"
  key="${key:-$(openssl rand -base64 32)}"
  # All that needs space on the disk comes before the change.
  (umask 077 &&
    { grep -vE '^(SHOPIFY_APPS|ENCRYPTION_KEY)=' .env &&
      printf 'SHOPIFY_APPS=%s\nENCRYPTION_KEY=%s\n' "${apps#,}" "$key"; } >"$work/new" &&
    cp .env "$work/old" && sync "$work/new" "$work/old" && : >"$work/start" && echo "$name" >>"$memory") || {
    rm -f "$work"/*
    stop "The disk cannot keep the app. Nothing changed."
  }
  mv "$work/new" .env
  if ! start --no-build server </dev/null; then
    echo "Primrow does not start with the app $id. The cause is above." >&2
    end_change
    exit 1
  fi
  # Without the old settings, a stop between these two only starts Primrow again.
  rm "$work/old"
  rm "$work/start"
  # Before AWS deletes the message, because the person then reads a success.
  sync "$work"
}

# An older version would start with a newer database, and write wrong data without an error. The table
# migration has the names of the files that changed the database $1. This prints each name that the image
# of the server does not know. The files of the clone can be newer than the image.
unknown_changes() {
  local names known
  names="$(database psql -U primrow -d "$1" -qAtc 'select name from migration')" &&
    known="$(docker compose run --rm --no-deps -T --entrypoint sh server -c 'cd packages && ls */migrations/*.sql' </dev/null |
      sed 's|/migrations/|/|; s|^core/||')" &&
    { grep -vxF "$known" <<<"$names" || true; }
}

restore() {
  if [ -e "$state" ]; then stop "First end the update"; fi
  start_database
  is_good "$1" || stop "The copy $1 is damaged. This command changed nothing."
  refuse_replaced
  remove primrow_new
  database createdb -U primrow primrow_new
  local reason="" unknown
  if ! database pg_restore -U primrow --dbname=primrow_new --exit-on-error <"$1"; then
    reason="PostgreSQL cannot read it into a new database. The cause is above."
  elif ! database psql -U primrow -d primrow_new -qc 'select from migration limit 0'; then
    reason="It is not a copy of Primrow."
  elif ! unknown="$(unknown_changes primrow_new)"; then
    reason="Its version is not clear. The cause is above."
  elif [ -n "$unknown" ]; then
    reason="It is from a newer version of Primrow. Use scripts/server.sh update first."
  fi
  if [ -n "$reason" ]; then
    remove primrow_new
    stop "The copy $1 is not used. $reason This command changed nothing."
  fi
  docker compose stop server
  copy=""
  save || true
  if ! replace_database primrow_new; then
    start || true
    stop "The copy $1 is not used. The cause is above."
  fi
  start || stop "This server has the data of $1, but it does not start."
  remove_old_copies
  echo "This server has the data of $1"
}

# While an update runs, $state has the version from before. When the way back starts, it also gets the
# word "back". As soon as the new version can change the data, the database primrow_before has the data
# from before. A later command never selects between the two databases itself, because merchants
# possibly used the server in the meantime.
old_code() {
  local image
  old_files
  for image in $(built); do
    # A person can delete the old images to get space.
    docker tag "$image:before" "$image" || { docker compose build; return; }
  done
}
# A checkout that stops, for example because the disk is full, leaves half of the files. $state.patch has
# the changes that a person made in the files of Primrow before the update.
old_files() {
  local late
  late="$state-$(date +%F-%H%M%S).patch"
  git diff-index --binary --patch HEAD >"$late"
  if [ ! -s "$late" ] || cmp -s "$late" "$state.patch"; then
    rm "$late"
  else
    echo "The files of Primrow changed during the update. Their changes are now only in $late"
  fi
  git checkout --quiet --force --detach "$old"
  # With --index, the next try can remove a new file of the person before it brings it back.
  if [ -s "$state.patch" ]; then git apply --index "$state.patch"; fi
}
# The images that a version builds. The others have a version after a colon.
built() { docker compose config --images | grep -v :; }

go_back() {
  echo back >>"$state"
  # A new service can have the port of an old one. The settings of the new version can be wrong.
  docker compose rm --stop --force || true
  old_code
  start_database
  if exists primrow_before; then
    replace_database primrow_before
    echo "This server has its data from before the update"
  fi
  rm "$state"
  echo "This server has the version $old"
  start --no-build || stop "But it does not start."
}

complete() {
  rm "$state"
  remove primrow_before
  echo "This server has the version $(git rev-parse HEAD)"
}

finish_last_update() {
  echo "The last update did not end"
  start_database
  if ! exists primrow_before; then
    # The new version did not change the data, or the old data is back.
    go_back
  elif grep -q back "$state"; then
    stop "The way back stopped before the old data was back."
  elif start --no-build; then
    complete
  else
    stop "The present version does not start."
  fi
}

# Merchants can change data as soon as the server answers, and that is before it is ready.
save_and_go_back() {
  docker compose stop server
  copy=""
  if exists primrow_before; then save || true; fi
  go_back
}

keep() {
  start_database
  exists primrow_before || stop "The new version did not start yet, or the old data is already back. Use scripts/server.sh back."
  start --no-build || stop "The present version does not start."
  complete
}

update() {
  local new image postgres name
  if [ -e "$state" ]; then finish_last_update; fi

  git fetch --quiet origin
  # The branch main of this clone stays at an old version.
  new="$(git rev-parse --verify --quiet "origin/$1^{commit}" || git rev-parse --verify --quiet "$1^{commit}")" ||
    stop "The version $1 does not exist"
  git cat-file -e "$new:scripts/server.sh" 2>/dev/null || stop "The version $1 is too old for this command"
  old="$(git rev-parse HEAD)"
  postgres="$(docker compose config --images postgres)"
  start_database
  refuse_replaced
  for name in primrow_before primrow_new primrow_discard; do remove "$name"; done
  for image in $(built); do docker tag "$image" "$image:before"; done

  echo "Update from $old to $new"
  git diff-index --binary --patch HEAD >"$state.patch"
  # In two steps, because an empty file does not tell the old version.
  echo "$old" >"$state.new"
  mv "$state.new" "$state"
  if ! git checkout --quiet --detach "$new"; then
    old_files
    rm "$state"
    stop "This server keeps its version"
  fi
  # The old version answers until the new one is complete.
  local reason=""
  if ! image="$(docker compose config --images postgres)"; then
    reason="Docker Compose cannot read its settings."
  elif [ "$image" != "$postgres" ]; then
    reason="It has a different PostgreSQL, which cannot read the present files."
  # An older image of Node or Caddy on this server can have a fault that a newer one does not have.
  elif ! docker compose build --pull; then
    reason="Docker cannot build it."
  fi
  if [ -n "$reason" ]; then
    old_code
    rm "$state"
    stop "The version $new does not operate. $reason This server keeps $old."
  fi

  # No change of a merchant must come between the copy and the new version.
  docker compose stop server
  if save && disconnect && database createdb -U primrow --template=primrow primrow_before; then
    if start; then
      complete
      remove_old_copies
      return
    fi
    docker compose logs --tail 40 server >&2 || true
  fi
  echo "The version $new does not operate. This server goes back to $old." >&2
  save_and_go_back
  exit 1
}

# After an update that did not end, only a person knows which data is correct.
# shellcheck disable=SC2329 # The trap uses it.
explain() { # exit code
  # In a trap, `return` without a number gives the code from before the trap, and `set -e` then stops the trap.
  if [ "$1" -eq 0 ] || [ ! -e "$state" ]; then return 0; fi
  cat >&2 <<EOT || true
An update from the version $(head -n 1 "$state") did not end. Correct the cause above, and then select:
  scripts/server.sh back   The old version, and its data from before the update
  scripts/server.sh keep   The present version, and the present data
${copy:+The last copy of the data is $copy}
EOT
}

# Two commands at the same time would use the same names. macOS has no flock.
lock() { exec 9>"$(git rev-parse --git-path primrow-lock)"; }
one_at_a_time() {
  command -v flock >/dev/null || return 0
  lock
  flock --nonblock 9 && return
  echo "A different scripts/server.sh runs now. This one waits." >&2
  flock --timeout 1800 9 || stop "The different one did not end"
}

# Docker gives 1 when the server does not run, and our programs use 1 for a different thing.
need_program() { # file, result
  if ! docker compose exec -T server test -e "apps/server/src/$1"; then
    echo "The server does not run, or its version does not have this command, so $2" >&2
    exit 2
  fi
}

find_state() {
  copy=""
  state="$(git rev-parse --git-path primrow-update)"
}

# Bash reads this block before it starts, because an update replaces this file.
main() {
  file=""
  case "${1:-} $#" in
    "copy 1" | "stores 1" | "watch 1" | "answers 1" | "release 1" | "app 1" | "update 1" | "update 2" | "back 1" | "keep 1") ;;
    "stop-store 2" | "start-store 2" | "set-plan 5" | "remove-plan 2") ;;
    "restore 2")
      [ -f "$2" ] && [ -r "$2" ] || stop "The file $2 does not exist, or you cannot read it"
      file="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
      ;;
    *) sed -n '3,17p' "$0"; exit 2 ;;
  esac
  cd "$(dirname "$0")/.."
  # These do not wait for a copy or an update.
  case "$1" in
    stores)
      need_program stores.ts "nobody can know the state of the stores"
      docker compose exec -T server node apps/server/src/stores.ts
      exit
      ;;
    stop-store | start-store)
      need_program switch-store.ts "nothing changed"
      docker compose exec -T server node apps/server/src/switch-store.ts "${1%-store}" "$2"
      exit
      ;;
    set-plan | remove-plan)
      need_program store-plan.ts "nothing changed"
      docker compose exec -T server node apps/server/src/store-plan.ts "${1%-plan}" "${@:2}"
      exit
      ;;
    watch)
      watch
      exit
      ;;
    answers)
      answers
      exit
      ;;
    release)
      find_state
      release
      exit
      ;;
    app)
      find_state
      take_app
      exit
      ;;
    update)
      # Only infra/demo/start.sh writes this. An update would lose the settings of infra/demo/compose.yaml.
      if grep -qs '^DEMO_STORE_ID=' .env; then
        stop "This is a server of the public demo. infra/README.md tells how to release the demo. Nothing changed."
      fi
      ;;
  esac
  one_at_a_time
  find_state
  old="$(head -n 1 "$state" 2>/dev/null || true)"
  case "$1" in
    copy)
      # The disk must have a place for the new copy. But without this file, each old one can be necessary.
      if [ -e "$unsent" ]; then remove_old_copies; fi
      save
      touch "$unsent"
      remove_old_copies
      send
      rm "$unsent"
      remove_old_copies
      remove_sent_copies
      exit
      ;;
    back | keep) [ -n "$old" ] || stop "No update is open" ;;
  esac
  trap 'explain "$?"' EXIT
  case "$1" in
    restore) restore "$file" ;;
    update) update "${2:-main}" ;;
    back)
      start_database
      save_and_go_back
      ;;
    keep) keep ;;
  esac
  exit
}
main "$@"
