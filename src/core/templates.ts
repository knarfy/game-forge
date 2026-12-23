// Runtime code dropped into game projects by Game Forge. Keep each template self-contained.

export function unrealSubsystemH(api: string): string {
  return `// Game Forge dialogue subsystem (generated). Reads Content/GameForge/Dialogue/<Id>.json
#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "Dom/JsonObject.h"
#include "GFDialogueSubsystem.generated.h"

class USoundBase;

UCLASS()
class ${api} UGFDialogueSubsystem : public UGameInstanceSubsystem
{
	GENERATED_BODY()
public:
	/** Language code (en, es...). Empty = first language of the dialogue. */
	UPROPERTY(BlueprintReadWrite, Category = "GameForge|Dialogue")
	FString Language;

	UFUNCTION(BlueprintCallable, Category = "GameForge|Dialogue")
	bool LoadDialogue(const FString& DialogueId);

	/** Go to the start node (or NodeId). Returns false when the dialogue is over. */
	UFUNCTION(BlueprintCallable, Category = "GameForge|Dialogue")
	bool Start(const FString& NodeId = TEXT(""));

	UFUNCTION(BlueprintCallable, Category = "GameForge|Dialogue")
	bool Advance();

	UFUNCTION(BlueprintCallable, Category = "GameForge|Dialogue")
	bool Choose(int32 ChoiceIndex);

	UFUNCTION(BlueprintPure, Category = "GameForge|Dialogue")
	FText GetText() const;

	UFUNCTION(BlueprintPure, Category = "GameForge|Dialogue")
	FText GetSpeakerName() const;

	UFUNCTION(BlueprintPure, Category = "GameForge|Dialogue")
	FString GetSpeakerId() const;

	UFUNCTION(BlueprintPure, Category = "GameForge|Dialogue")
	FString GetEmotion() const;

	UFUNCTION(BlueprintPure, Category = "GameForge|Dialogue")
	TArray<FText> GetChoices() const;

	/** Event name attached to the current line (empty if none). */
	UFUNCTION(BlueprintPure, Category = "GameForge|Dialogue")
	FString GetEvent() const;

	UFUNCTION(BlueprintPure, Category = "GameForge|Dialogue")
	bool IsFinished() const { return !Current.IsValid(); }

	/** Voice line imported to /Game/GameForge/Voice/<lang>/<dialogue>/<node>. */
	UFUNCTION(BlueprintCallable, Category = "GameForge|Dialogue")
	USoundBase* GetVoice() const;

private:
	TSharedPtr<FJsonObject> Data;
	TMap<FString, TSharedPtr<FJsonObject>> Nodes;
	TSharedPtr<FJsonObject> Current;
	FString DialogueName;

	FString Lang() const;
	FString Pick(const TSharedPtr<FJsonObject>& Texts) const;
	bool Goto(const FString& NodeId);
};
`;
}

export const UNREAL_SUBSYSTEM_CPP = `// Game Forge dialogue subsystem (generated).
#include "GFDialogueSubsystem.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Sound/SoundBase.h"

bool UGFDialogueSubsystem::LoadDialogue(const FString& DialogueId)
{
	const FString Path = FPaths::ProjectContentDir() / TEXT("GameForge/Dialogue") / (DialogueId + TEXT(".json"));
	FString Json;
	if (!FFileHelper::LoadFileToString(Json, *Path))
	{
		UE_LOG(LogTemp, Error, TEXT("GameForge: cannot read %s"), *Path);
		return false;
	}
	TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Json);
	if (!FJsonSerializer::Deserialize(Reader, Data) || !Data.IsValid()) return false;
	Nodes.Reset();
	for (const TSharedPtr<FJsonValue>& V : Data->GetArrayField(TEXT("nodes")))
	{
		TSharedPtr<FJsonObject> N = V->AsObject();
		Nodes.Add(N->GetStringField(TEXT("id")), N);
	}
	DialogueName = DialogueId;
	Current.Reset();
	return true;
}

FString UGFDialogueSubsystem::Lang() const
{
	if (!Data.IsValid()) return TEXT("en");
	const TArray<TSharedPtr<FJsonValue>>& Langs = Data->GetArrayField(TEXT("languages"));
	for (const TSharedPtr<FJsonValue>& L : Langs) if (L->AsString() == Language) return Language;
	const FString Culture = FInternationalization::Get().GetCurrentCulture()->GetTwoLetterISOLanguageName();
	for (const TSharedPtr<FJsonValue>& L : Langs) if (L->AsString() == Culture) return Culture;
	return Langs.Num() ? Langs[0]->AsString() : TEXT("en");
}

FString UGFDialogueSubsystem::Pick(const TSharedPtr<FJsonObject>& Texts) const
{
	if (!Texts.IsValid()) return FString();
	FString Out;
	if (Texts->TryGetStringField(Lang(), Out)) return Out;
	for (const auto& Pair : Texts->Values) return Pair.Value->AsString();
	return FString();
}

bool UGFDialogueSubsystem::Goto(const FString& NodeId)
{
	const TSharedPtr<FJsonObject>* Found = Nodes.Find(NodeId);
	Current = Found ? *Found : nullptr;
	return Current.IsValid();
}

bool UGFDialogueSubsystem::Start(const FString& NodeId)
{
	if (!Data.IsValid()) return false;
	return Goto(NodeId.IsEmpty() ? Data->GetStringField(TEXT("start")) : NodeId);
}

bool UGFDialogueSubsystem::Advance()
{
	if (!Current.IsValid()) return false;
	bool bEnd = false;
	Current->TryGetBoolField(TEXT("end"), bEnd);
	FString Next;
	if (bEnd || !Current->TryGetStringField(TEXT("next"), Next)) { Current.Reset(); return false; }
	return Goto(Next);
}

bool UGFDialogueSubsystem::Choose(int32 ChoiceIndex)
{
	const TArray<TSharedPtr<FJsonValue>>* Choices;
	if (!Current.IsValid() || !Current->TryGetArrayField(TEXT("choices"), Choices) || !Choices->IsValidIndex(ChoiceIndex)) return false;
	return Goto((*Choices)[ChoiceIndex]->AsObject()->GetStringField(TEXT("next")));
}

FText UGFDialogueSubsystem::GetText() const
{
	return Current.IsValid() ? FText::FromString(Pick(Current->GetObjectField(TEXT("text")))) : FText::GetEmpty();
}

FString UGFDialogueSubsystem::GetSpeakerId() const
{
	return Current.IsValid() ? Current->GetStringField(TEXT("speaker")) : FString();
}

FText UGFDialogueSubsystem::GetSpeakerName() const
{
	const FString Id = GetSpeakerId();
	const TSharedPtr<FJsonObject>* Chars;
	if (Data.IsValid() && Data->TryGetObjectField(TEXT("characters"), Chars))
	{
		const TSharedPtr<FJsonObject>* C;
		if ((*Chars)->TryGetObjectField(Id, C)) return FText::FromString(Pick((*C)->GetObjectField(TEXT("name"))));
	}
	return FText::FromString(Id);
}

FString UGFDialogueSubsystem::GetEmotion() const
{
	FString E;
	if (Current.IsValid()) Current->TryGetStringField(TEXT("emotion"), E);
	return E;
}

FString UGFDialogueSubsystem::GetEvent() const
{
	FString E;
	if (Current.IsValid()) Current->TryGetStringField(TEXT("event"), E);
	return E;
}

TArray<FText> UGFDialogueSubsystem::GetChoices() const
{
	TArray<FText> Out;
	const TArray<TSharedPtr<FJsonValue>>* Choices;
	if (Current.IsValid() && Current->TryGetArrayField(TEXT("choices"), Choices))
		for (const TSharedPtr<FJsonValue>& V : *Choices) Out.Add(FText::FromString(Pick(V->AsObject()->GetObjectField(TEXT("text")))));
	return Out;
}

USoundBase* UGFDialogueSubsystem::GetVoice() const
{
	if (!Current.IsValid()) return nullptr;
	const FString Node = Current->GetStringField(TEXT("id"));
	const FString Path = FString::Printf(TEXT("/Game/GameForge/Voice/%s/%s/%s.%s"), *Lang(), *DialogueName, *Node, *Node);
	return LoadObject<USoundBase>(nullptr, *Path);
}
`;

/** Unreal editor Python: import every file under RawAssets/GameForge into /Game/GameForge/... */
export const UNREAL_IMPORT_PY = `import os, unreal

ROOT = os.path.join(unreal.Paths.project_dir(), "RawAssets", "GameForge")
EXT = {".wav", ".fbx", ".png", ".jpg", ".glb", ".gltf"}
tasks = []
for dirpath, _, files in os.walk(ROOT):
    for f in files:
        ext = os.path.splitext(f)[1].lower()
        if ext not in EXT:
            continue
        src = os.path.join(dirpath, f)
        rel = os.path.relpath(dirpath, ROOT).replace("\\\\", "/")
        dest = "/Game/GameForge" + ("" if rel == "." else "/" + rel)
        t = unreal.AssetImportTask()
        t.filename = src
        t.destination_path = dest
        t.automated = True
        t.replace_existing = True
        t.save = True
        skeletal = False
        if ext == ".fbx":
            with open(src, "rb") as fh:
                skeletal = b"LimbNode" in fh.read()
        if ext == ".fbx" and not skeletal:
            # static props made of several Blender objects -> one asset (characters keep the default skeletal import)
            ui = unreal.FbxImportUI()
            ui.automated_import_should_detect_type = True
            ui.import_materials = True
            ui.import_animations = True
            try:
                ui.static_mesh_import_data.set_editor_property("combine_meshes", True)
            except Exception as e:
                unreal.log_warning("GameForge: combine_meshes not available: %s" % e)
            t.options = ui
        tasks.append(t)
unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks(tasks)
ok = sum(1 for t in tasks if t.imported_object_paths)
for t in tasks:
    if not t.imported_object_paths:
        print("GAMEFORGE_FAILED " + t.filename)
print("GAMEFORGE_IMPORT %d/%d" % (ok, len(tasks)))
`;
