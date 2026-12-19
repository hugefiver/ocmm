{
  lib,
  pkgs,
  packageSets,
}:
let
  systems = [
    "x86_64-linux"
    "aarch64-linux"
    "x86_64-darwin"
    "aarch64-darwin"
  ];
  packageNames = [ "ocmm-lsp" "ocmm-unwrapped" "ocmm" "default" ];
  drvPaths = lib.genAttrs systems (
    system:
    lib.genAttrs packageNames (
      name: builtins.unsafeDiscardStringContext packageSets.${system}.${name}.drvPath
    )
  );
in
pkgs.runCommand "ocmm-cross-system-drv-paths" {
  passAsFile = [ "drvPaths" ];
  drvPaths = builtins.toJSON drvPaths;
} ''
  cp "$drvPathsPath" "$out"
''
