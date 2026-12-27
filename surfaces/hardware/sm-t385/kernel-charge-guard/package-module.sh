#!/bin/sh
# Run inside the exact prepared kernel source with clang 23.1.7 / pahole 1.32.
set -eu
[ "$#" = 3 ] || { echo 'usage: package-module.sh built.ko live.btf output.ko' >&2; exit 2; }
[ "$(sha256sum .config | cut -d ' ' -f1)" = 1e1f1625b8df78267ba5e02d9cc4c186c5dc5ef7183f18efbe0fc665ffd569d7 ]
[ "$(sha256sum "$2" | cut -d ' ' -f1)" = a458ac6dc7748ee2e8886f0a11a6ce8c9700a0206de93989e4d4b48bd2e523f1 ]
[ "$(pahole --version)" = v1.32 ]
[ ! -e "$3" ]
llvm-objcopy --remove-section=.BTF --remove-section=.BTF.base "$1" "$3"
export PAHOLE=pahole OBJCOPY=llvm-objcopy objtree=.
export PAHOLE_FLAGS='-j4 --btf_features=encode_force,var,float,enum64,decl_tag,type_tag,optimized_func,consistent_func,decl_tag_kfuncs --btf_features=attributes --btf_features=layout --lang_exclude=rust'
export RESOLVE_BTFIDS=tools/bpf/resolve_btfids/resolve_btfids
export RESOLVE_BTFIDS_FLAGS=--fatal_warnings
sh scripts/gen-btf.sh --btf_base "$2" "$3"
llvm-strip --strip-debug "$3"
zstd -q "$3" -o "$3.zst"
